"""Evaluation queries for unified search, stratified by intent.

    name            a profile/listing name as typed (sometimes partial or lowercase)
    typo            the same with 1-2 keyboard-style edits ("mohwak")
    genre_location  "shoegaze bands houston", "punk show this weekend dallas"     (LLM)
    gear            "bass amp for rent", "cheap snare drum austin"                (LLM)
    descriptive     "small bar with a stage downtown", "sound engineer for hire"  (LLM)

Every query keeps the `seed` entity it was written from, but relevance comes from
pooled judging (judge.py), not from the seed: many entities can satisfy a query.
The LLM never sees the seed's name, and LLM queries that still contain a name are
dropped, so descriptive queries cannot be solved by name matching alone.

Each query also gets a viewer (a user, local to the seed 70% of the time) for the
personalization features, and a 60/20/20 train/val/test split stratified by intent.

    python -m data_gen.gen_queries                 # 600 queries via the Claude Code CLI
    python -m data_gen.gen_queries --mode api      # via ANTHROPIC_API_KEY instead
"""
from __future__ import annotations

import argparse
import json
import random
import sys
import time
from pathlib import Path

from backline_rank.corpus import DATA, SearchDoc, load_corpus
from backline_rank.text import fold

from .llm import LLM, CliError, items_schema

OUT = DATA / "queries.jsonl"
COUNTS = {"name": 120, "typo": 120, "genre_location": 120, "gear": 90, "descriptive": 150}
NAME_TYPE_MIX = {"band": 0.45, "venue": 0.25, "user": 0.2, "listing": 0.1}
LLM_SEED_TYPES = {"genre_location": ("band", "show"), "gear": ("listing",), "descriptive": ("band", "venue", "show", "user")}
LOCAL_VIEWER = 0.7
SPLITS = (("train", 0.6), ("val", 0.2), ("test", 0.2))
CHUNK = 25
MODEL = "claude-haiku-5-5"

SYSTEM = (
    "You write realistic search queries for a local live-music app (bands, venues, shows, fans, music workers "
    "and a gear marketplace in Texas and the US South). Write what a real person would type into the search "
    "box: short, mostly lowercase, sometimes without prepositions, occasionally sloppy. Never include a "
    "band, venue or person name. Return exactly one query per input id."
)
INSTRUCTIONS = {
    "genre_location": "For each seed (a band or an upcoming show), write a 2-6 word query a fan would type to find "
                      "bands or shows like it: name a genre (or a close variant) and often the city; for shows, "
                      "sometimes add a time word like tonight or this weekend.",
    "gear": "For each gear listing, write a 2-7 word query someone shopping for that kind of gear would type. Do not "
            "copy the title; you may mention renting or buying, a budget, a brand, or the city.",
    "descriptive": "For each seed, write a 3-10 word query that describes what the searcher wants without naming it: "
                   "a band's sound or vibe, a venue's size or kind of room, a show's feel, or a worker's craft "
                   "(for example someone looking to hire a sound engineer). Mention the city about half the time.",
}

KEYBOARD = {c: n for row in ("qwertyuiop", "asdfghjkl", "zxcvbnm")
            for i, c in enumerate(row) for n in [row[max(i - 1, 0):i] + row[i + 1:i + 2]]}


def edit_distance(a: str, b: str) -> int:
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def make_typo(name: str, rng: random.Random) -> str:
    """1-2 edits (drop, swap, neighbour key, doubled letter) inside the name's longer words."""
    for _ in range(50):
        words = name.split()
        idx = [i for i, w in enumerate(words) if sum(ch.isalpha() for ch in w) >= 4] or list(range(len(words)))
        n_edits = 1 if len(name) < 8 else rng.choice((1, 1, 2))
        for _ in range(n_edits):
            i = rng.choice(idx)
            w = list(words[i])
            pos = [j for j, ch in enumerate(w) if ch.isalpha()]
            if len(pos) < 2:
                continue
            j = rng.choice(pos[1:])  # keep the first letter, like most real typos
            op = rng.choice(("drop", "swap", "near", "double"))
            if op == "drop":
                del w[j]
            elif op == "swap" and j + 1 < len(w):
                w[j], w[j + 1] = w[j + 1], w[j]
            elif op == "near" and w[j].lower() in KEYBOARD:
                w[j] = rng.choice(KEYBOARD[w[j].lower()])
            else:
                w.insert(j, w[j])
            words[i] = "".join(w)
        typo = " ".join(words)
        if 1 <= edit_distance(fold(typo), fold(name)) <= 2:
            return typo.lower() if rng.random() < 0.6 else typo
    raise ValueError(f"could not make a typo of {name!r}")


def _name_variant(name: str, rng: random.Random) -> str:
    words = name.split()
    if len(words) > 1 and rng.random() < 0.25:
        rest = words[1:] if words[0].lower() == "the" else words
        words = rest[:1] if len(rest[0]) >= 5 else rest
    q = " ".join(words)
    return q.lower() if rng.random() < 0.5 else q


def _pick_seeds(docs: list[SearchDoc], types: dict[str, float] | tuple[str, ...], n: int, rng: random.Random,
                eligible=lambda d: True) -> list[SearchDoc]:
    """About n docs without replacement, spread over `types` (weights or round-robin)."""
    weights = types if isinstance(types, dict) else {t: 1 / len(types) for t in types}
    pools = {t: [d for d in docs if d.type == t and eligible(d)] for t in weights}
    for p in pools.values():
        rng.shuffle(p)
    out: list[SearchDoc] = []
    while len(out) < n and any(pools.values()):
        live = [t for t in weights if pools[t]]
        t = rng.choices(live, [weights[x] for x in live])[0]
        out.append(pools[t].pop())
    return out


def name_queries(docs: list[SearchDoc], n: int, rng: random.Random, intent: str, taken: set[str] | None = None) -> list[dict]:
    taken = set() if taken is None else taken
    out = []
    for d in _pick_seeds(docs, NAME_TYPE_MIX, n * 3, rng):
        name = rng.choice(d.names) if d.type == "user" else d.names[0]
        q = make_typo(name, rng) if intent == "typo" else _name_variant(name, rng)
        if fold(q) in taken or len(fold(q)) < 3:
            continue
        taken.add(fold(q))
        out.append({"query": q, "intent": intent, "seed": d.key, "source": "template"})
        if len(out) == n:
            break
    return out


def seed_brief(d: SearchDoc, intent: str) -> dict:
    """What the LLM may see: attributes only, never a name."""
    f = d.fields
    brief: dict = {"id": d.key, "type": d.type, "city": f"{d.city}, {d.state}" if d.state else d.city}
    if f.get("genre"):
        brief["genres"] = f["genre"]
    if f.get("craft"):
        brief["crafts"] = f["craft"]
    if d.type == "listing":
        brief["category"] = f.get("category")
        brief["price"] = d.meta.get("price")
    if d.type == "venue":
        brief["capacity"] = d.meta.get("capacity")
    if d.type == "show":
        brief["date"] = d.meta.get("date")
    if intent in ("descriptive", "gear"):
        text = f.get("bio") or f.get("notes") or ""
        for name in d.names:
            text = text.replace(name, "[name]")
        brief["about"] = text
    return brief


def _leaks_name(query: str, d: SearchDoc) -> bool:
    q = fold(query)
    return any(len(fold(n)) >= 4 and fold(n) in q for n in d.names)


def llm_queries(llm, docs: list[SearchDoc], intent: str, n: int, rng: random.Random,
                taken: set[str] | None = None) -> list[dict]:
    taken = set() if taken is None else taken
    eligible = (lambda d: bool(d.fields.get("craft"))) if intent == "descriptive" else (lambda d: True)
    types = LLM_SEED_TYPES[intent]
    seeds = _pick_seeds(docs, types, int(n * 1.15) + 1, rng,
                        lambda d: d.type != "user" or eligible(d))
    by_key = {d.key: d for d in seeds}
    schema = items_schema({"query": {"type": "string"}})
    out: list[dict] = []
    for i in range(0, len(seeds), CHUNK):
        chunk = seeds[i:i + CHUNK]
        briefs = json.dumps([seed_brief(d, intent) for d in chunk], ensure_ascii=False)
        res = llm.json(SYSTEM, f"{INSTRUCTIONS[intent]}\n\n{briefs}", schema) or {}
        wanted = {d.key for d in chunk}
        for item in res.get("items", []):
            d = by_key.get(item.get("id")) if item.get("id") in wanted else None
            q = (item.get("query") or "").strip()
            if not d or not q or _leaks_name(q, d) or fold(q) in taken:
                continue
            wanted.discard(d.key)
            taken.add(fold(q))
            out.append({"query": q, "intent": intent, "seed": d.key, "source": "llm"})
        print(f"{intent}: {len(out)}/{n}", file=sys.stderr)
    return out[:n]


def assign_viewers(queries: list[dict], docs: list[SearchDoc], rng: random.Random) -> None:
    users = [d for d in docs if d.type == "user"]
    by_city: dict[str | None, list[SearchDoc]] = {}
    for u in users:
        by_city.setdefault(u.city, []).append(u)
    city_of = {d.key: d.city for d in docs}
    for q in queries:
        local = by_city.get(city_of.get(q["seed"]))
        u = rng.choice(local) if local and rng.random() < LOCAL_VIEWER else rng.choice(users)
        q["viewer"] = {"id": u.id, "city": u.city}


def assign_splits(queries: list[dict], rng: random.Random) -> None:
    for intent in dict.fromkeys(q["intent"] for q in queries):
        group = [q for q in queries if q["intent"] == intent]
        rng.shuffle(group)
        lo = 0
        cum = 0.0
        for name, frac in SPLITS:
            cum += frac
            hi = round(len(group) * cum)
            for q in group[lo:hi]:
                q["split"] = name
            lo = hi


def build_queries(docs: list[SearchDoc], llm, counts: dict[str, int] = COUNTS, seed: int = 670) -> list[dict]:
    rng = random.Random(seed)
    taken: set[str] = set()
    queries: list[dict] = []
    for intent, n in counts.items():
        if intent in ("name", "typo"):
            queries += name_queries(docs, n, rng, intent, taken)
        else:
            queries += llm_queries(llm, docs, intent, n, rng, taken)
    for i, q in enumerate(queries):
        q["qid"] = f"q{i:04d}"
    assign_viewers(queries, docs, rng)
    assign_splits(queries, rng)
    return [{k: q[k] for k in ("qid", "query", "intent", "seed", "source", "viewer", "split")} for q in queries]


DEPENDENT = ("queries.jsonl", "pool.json", "judgments.jsonl", "hand_sample.json", "hand_labels.jsonl")


def retire_labels(data_dir: Path = DATA) -> Path | None:
    """Move the old query set and everything keyed by its qids to data/stale-<time>/."""
    present = [data_dir / n for n in DEPENDENT if (data_dir / n).exists()]
    if not present:
        return None
    dest = data_dir / f"stale-{time.strftime('%Y%m%d-%H%M%S')}"
    dest.mkdir()
    for p in present:
        p.rename(dest / p.name)
    return dest


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mode", choices=["cli", "api"], default="cli")
    ap.add_argument("--model", default=MODEL)
    ap.add_argument("--scale", type=float, default=1.0, help="multiply every intent's count")
    ap.add_argument("--seed", type=int, default=670)
    ap.add_argument("--force", action="store_true",
                    help=f"replace {OUT.name}; its pool and labels are moved to data/stale-*/")
    args = ap.parse_args(argv)
    if OUT.exists() and not args.force:
        print(f"{OUT} exists and its labels depend on it; pass --force to regenerate.", file=sys.stderr)
        return 1
    counts = {k: max(1, round(v * args.scale)) for k, v in COUNTS.items()}
    try:
        queries = build_queries(load_corpus(), LLM(args.mode, args.model), counts, args.seed)
    except CliError as e:
        print(f"Claude CLI failed: {e}", file=sys.stderr)
        return 1
    if (moved := retire_labels()) is not None:
        print(f"Moved the previous queries, pool and labels to {moved}")
    OUT.write_text("".join(json.dumps(q, ensure_ascii=False) + "\n" for q in queries), encoding="utf8")
    print(f"Wrote {len(queries)} queries to {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
