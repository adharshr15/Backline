"""The unified search corpus: one SearchDoc per searchable profile, show or listing.

Built from the generator export (data/entities.jsonl + genres.json + cities.json) and
filtered with the same visibility rules the API applies: upcoming shows only, ACTIVE
listings only (deleted rows are never exported). Posts are not searchable. Scenes are
searchable in the app but are not part of the generated corpus.

Latent generator variables (band `popularity`, user `role`) are deliberately left out:
rankers may only see what the app's database would show them.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"

TYPES = ("user", "band", "venue", "show", "listing")
STATE_NAMES = {"TX": "Texas", "LA": "Louisiana", "OK": "Oklahoma", "AR": "Arkansas", "NM": "New Mexico"}
# Words people put in queries to say what they want ("bands in austin", "amp for rent").
KIND_WORDS = {
    "user": "person people musician artist crew",
    "band": "band artist group act music",
    "venue": "venue club bar room stage place",
    "show": "show gig concert event live tonight",
    "listing": "gear equipment listing marketplace",
}


@dataclass(frozen=True)
class SearchDoc:
    type: str
    id: str
    fields: dict[str, str]
    names: tuple[str, ...]  # what the trigram index matches, like the pg_trgm name columns
    city: str | None = None
    state: str | None = None
    lat: float | None = None
    lng: float | None = None
    meta: dict = field(default_factory=dict)

    @property
    def key(self) -> str:
        return f"{self.type}:{self.id}"


def _parse_date(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def build_docs(entities: list[dict], genres: list[dict], cities: list[dict], now: datetime) -> list[SearchDoc]:
    by_slug = {g["slug"]: g for g in genres}
    city_by_key = {c["key"]: c for c in cities}
    band_genres = {e["id"]: e["genres"] for e in entities if e["kind"] == "BAND"}

    def genre_text(slugs: list[str]) -> str:
        out: list[str] = []
        for slug in slugs:
            g = by_slug.get(slug)
            if not g:
                out.append(slug.replace("-", " "))
                continue
            out += [g["name"], *g.get("aliases", [])]
            parent = by_slug.get(g.get("parent") or "")
            if parent:
                out.append(parent["name"])
        return " ".join(dict.fromkeys(out))  # dedupe, keep order

    def place(key: str | None) -> dict:
        c = city_by_key.get(key or "")
        if not c:
            return {"city": key, "state": None, "lat": None, "lng": None, "location": key or ""}
        state_name = STATE_NAMES.get(c["state"], "")
        return {"city": c["name"], "state": c["state"], "lat": c["lat"], "lng": c["lng"],
                "location": f"{c['name']} {c['state']} {state_name}".strip()}

    def doc(type_: str, e: dict, fields: dict[str, str], names: tuple[str, ...], meta: dict | None = None,
            lat: float | None = None, lng: float | None = None) -> SearchDoc:
        p = place(e.get("city"))
        fields = {**fields, "location": p["location"], "kind": KIND_WORDS[type_]}
        return SearchDoc(type_, e["id"], {k: v for k, v in fields.items() if v}, tuple(n for n in names if n),
                         p["city"], p["state"], lat if lat is not None else p["lat"], lng if lng is not None else p["lng"],
                         meta or {})

    docs: list[SearchDoc] = []
    for e in entities:
        match e["kind"]:
            case "USER":
                crafts = " ".join(c.replace("_", " ").lower() for c in e.get("crafts", []))
                docs.append(doc("user", e, {"name": f"{e['name']} {e['username']}", "bio": e.get("bio", ""),
                                            "craft": crafts}, (e["name"], e["username"])))
            case "BAND":
                docs.append(doc("band", e, {"name": e["name"], "bio": e.get("bio", ""), "genre": genre_text(e["genres"])},
                                (e["name"],)))
            case "VENUE":
                docs.append(doc("venue", e, {"name": e["name"], "bio": e.get("bio", "")}, (e["name"],),
                                {"capacity": e.get("capacity")}))
            case "SHOW":
                date = _parse_date(e["date"])
                if date < now:
                    continue
                lineup = [b["name"] for b in e["lineup"] if b.get("name")]
                venue = e["venue"].get("name") or ""
                slugs = [s for b in e["lineup"] for s in band_genres.get(b["id"], [])]
                docs.append(doc("show", e, {"name": " ".join([*lineup, venue]), "notes": e.get("notes", ""),
                                            "genre": genre_text(list(dict.fromkeys(slugs)))},
                                (*lineup, venue), {"date": e["date"], "status": e["status"],
                                                   "lineup": [b["id"] for b in e["lineup"]],
                                                   "venueId": e["venue"].get("id")}))
            case "LISTING":
                if e.get("status", "ACTIVE") != "ACTIVE":
                    continue
                kind_word = "for rent rental" if e["listingKind"] == "RENT" else "for sale"
                docs.append(doc("listing", e, {"name": e["title"], "bio": e.get("description", ""),
                                               "category": f"{e['category']} {kind_word}"},
                                (e["title"],), {"price": e["price"], "listingKind": e["listingKind"]},
                                e.get("lat"), e.get("lng")))
    return docs


def load_jsonl(path: Path) -> list[dict]:
    with path.open(encoding="utf8") as f:
        return [json.loads(line) for line in f if line.strip()]


def load_corpus(data_dir: Path = DATA) -> list[SearchDoc]:
    """The corpus as of the manifest's `now`, with LLM text applied when the export had it."""
    manifest = json.loads((data_dir / "manifest.json").read_text(encoding="utf8"))
    return build_docs(load_jsonl(data_dir / "entities.jsonl"),
                      json.loads((data_dir / "genres.json").read_text(encoding="utf8")),
                      json.loads((data_dir / "cities.json").read_text(encoding="utf8")),
                      _parse_date(manifest["now"]))
