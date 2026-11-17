"""The feed world: posts, shows and profiles from the generator export, and the app's
state at any instant `as_of` reconstructed from the interaction log.

Item keys are "post:<id>" / "show:<id>"; profile keys "user:<id>", "band:<id>",
"venue:<id>". Scenes are cities (the generator's SCENE_FOLLOW targets a city key).

An item is *live* at as_of when a feed could show it then: posts created in the last
POST_HORIZON days, and announced, not-yet-played, non-cancelled shows.
"""
from __future__ import annotations

import json
import math
from bisect import bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from ..corpus import DATA, load_jsonl

POST_HORIZON = timedelta(days=30)
RECENT = timedelta(days=7)
POST_ENGAGE = {"LIKE", "COMMENT"}
SHOW_ENGAGE = {"RSVP", "REPOST"}


def ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def ref_key(ref: dict) -> str:
    return f"{ref['type'].lower()}:{ref['id']}"


@dataclass(frozen=True)
class Item:
    key: str
    type: str  # post | show
    owner: str  # profile key whose output this is (post owner, show creator)
    city: str
    created: datetime
    genres: frozenset[str]
    date: datetime | None = None  # shows
    show: str | None = None  # posts attached to a show: its item key
    related: frozenset[str] = frozenset()  # profiles whose follow surfaces it (owner, lineup, venue)


@dataclass
class Event:
    t: datetime
    actor: str
    action: str
    target: str


class World:
    def __init__(self, entities: list[dict], events: list[dict], cities: list[dict]):
        self.cities = {c["key"]: c for c in cities}
        self.profile_city: dict[str, str] = {}
        self.profile_genres: dict[str, frozenset[str]] = {}
        self.users: dict[str, str] = {}  # user key -> home city
        band_genres = {}
        for e in entities:
            if e["kind"] in ("USER", "BAND", "VENUE"):
                k = f"{e['kind'].lower()}:{e['id']}"
                self.profile_city[k] = e["city"]
                if e["kind"] == "BAND":
                    band_genres[k] = frozenset(e["genres"])
                if e["kind"] == "USER":
                    self.users[k] = e["city"]
        venue_genres: dict[str, Counter] = defaultdict(Counter)
        for e in entities:
            if e["kind"] == "SHOW" and e["venue"].get("id"):
                for b in e["lineup"]:
                    venue_genres[f"venue:{e['venue']['id']}"].update(band_genres.get(f"band:{b['id']}", ()))
        self.profile_genres = {**band_genres,
                               **{v: frozenset(g for g, _ in c.most_common(4)) for v, c in venue_genres.items()}}

        self.items: dict[str, Item] = {}
        shows = [e for e in entities if e["kind"] == "SHOW" and e["status"] != "CANCELLED"]
        for e in shows:
            lineup = [f"band:{b['id']}" for b in e["lineup"]]
            venue = f"venue:{e['venue']['id']}" if e["venue"].get("id") else None
            genres = frozenset().union(*(band_genres.get(b, frozenset()) for b in lineup))
            owner = ref_key(e["createdBy"])
            self.items[f"show:{e['id']}"] = Item(
                f"show:{e['id']}", "show", owner, e["city"], ts(e["createdAt"]), genres, date=ts(e["date"]),
                related=frozenset([owner, *lineup, *([venue] if venue else [])]))
        for e in entities:
            if e["kind"] != "POST":
                continue
            owner = ref_key(e["owner"])
            show = f"show:{e['showId']}" if e.get("showId") else None
            show_item = self.items.get(show) if show else None
            genres = self.profile_genres.get(owner, frozenset()) | (show_item.genres if show_item else frozenset())
            self.items[f"post:{e['id']}"] = Item(f"post:{e['id']}", "post", owner, e["city"], ts(e["createdAt"]),
                                                 genres, show=show if show_item else None, related=frozenset([owner]))

        self.events = sorted((Event(ts(e["t"]), ref_key(e["actor"]), e["action"],
                                    f"{e['target']['type'].lower()}:{e['target']['id']}") for e in events),
                             key=lambda e: e.t)
        self._times = [e.t for e in self.events]
        self.now = self.events[-1].t if self.events else None

    @classmethod
    def load(cls, data_dir: Path = DATA) -> "World":
        world = cls(load_jsonl(data_dir / "entities.jsonl"), load_jsonl(data_dir / "interactions.jsonl"),
                    json.loads((data_dir / "cities.json").read_text(encoding="utf8")))
        world.now = ts(json.loads((data_dir / "manifest.json").read_text(encoding="utf8"))["now"])
        return world

    def events_between(self, start: datetime | None, end: datetime) -> list[Event]:
        """Events with start < t <= end."""
        lo = 0 if start is None else bisect_right(self._times, start)
        return self.events[lo:bisect_right(self._times, end)]

    def state(self, as_of: datetime) -> "State":
        return State(self, as_of)

    def live(self, as_of: datetime) -> list[Item]:
        return [i for i in self.items.values()
                if (i.type == "post" and as_of - POST_HORIZON < i.created <= as_of)
                or (i.type == "show" and i.created <= as_of and i.date >= as_of)]

    def labels(self, as_of: datetime, horizon: timedelta) -> dict[str, set[str]]:
        """user key -> live-at-as_of items the user engaged with in (as_of, as_of + horizon]."""
        live = {i.key for i in self.live(as_of)}
        out: dict[str, set[str]] = defaultdict(set)
        for e in self.events_between(as_of, as_of + horizon):
            if e.actor.startswith("user:") and e.target in live and \
                    (e.action in POST_ENGAGE or e.action in SHOW_ENGAGE):
                out[e.actor].add(e.target)
        return dict(out)


@dataclass
class UserView:
    """What the app knows about one user at as_of (empty history when simulating cold start)."""
    key: str
    city: str
    follows: set[str] = field(default_factory=set)
    scenes: set[str] = field(default_factory=set)
    genres: dict[str, float] = field(default_factory=dict)  # normalized taste estimate from history
    owner_affinity: Counter = field(default_factory=Counter)  # profile -> past engagements with its items
    engaged: set[str] = field(default_factory=set)  # items already engaged with
    activity: int = 0


class State:
    def __init__(self, world: World, as_of: datetime):
        self.world, self.as_of = world, as_of
        self.follows: dict[str, set[str]] = defaultdict(set)
        self.scenes: dict[str, set[str]] = defaultdict(set)
        self.followers: Counter = Counter()
        self.engagement: Counter = Counter()
        self.engagement_recent: Counter = Counter()
        self.comments: Counter = Counter()
        self.reposts: dict[str, list[tuple[datetime, str]]] = defaultdict(list)
        self.history: dict[str, list[Event]] = defaultdict(list)
        recent_from = as_of - RECENT
        for e in world.events_between(None, as_of):
            if e.action == "FOLLOW":
                self.follows[e.actor].add(e.target)
                self.followers[e.target] += 1
            elif e.action == "SCENE_FOLLOW":
                self.scenes[e.actor].add(e.target.split(":", 1)[1])
            elif e.action in POST_ENGAGE or e.action in SHOW_ENGAGE:
                self.engagement[e.target] += 1
                if e.t > recent_from:
                    self.engagement_recent[e.target] += 1
                if e.action == "COMMENT":
                    self.comments[e.target] += 1
                if e.action == "REPOST":
                    self.reposts[e.target].append((e.t, e.actor))
                self.history[e.actor].append(e)
            else:
                self.history[e.actor].append(e)
        self.live = world.live(as_of)

    def user(self, key: str, cold: bool = False) -> UserView:
        city = self.world.users[key]
        if cold:
            return UserView(key, city, scenes={city})
        genres: Counter = Counter()
        for p in self.follows.get(key, ()):
            for g in self.world.profile_genres.get(p, ()):
                genres[g] += 1.0
        affinity: Counter = Counter()
        engaged = set()
        for e in self.history.get(key, ()):
            item = self.world.items.get(e.target)
            if item is None:
                continue
            engaged.add(item.key)
            w = 1.0 if item.type == "show" else 0.5
            for g in item.genres:
                genres[g] += w
            for p in item.related:
                affinity[p] += 1
        norm = math.sqrt(sum(v * v for v in genres.values())) or 1.0
        return UserView(key, city, set(self.follows.get(key, ())), set(self.scenes.get(key, ())) | {city},
                        {g: v / norm for g, v in genres.items()}, affinity, engaged,
                        len(self.history.get(key, ())) + len(self.follows.get(key, ())))


def genre_sim(user: UserView, item: Item) -> float:
    """Cosine between the user's genre estimate and the item's (uniform) genres."""
    if not item.genres or not user.genres:
        return 0.0
    return sum(user.genres.get(g, 0.0) for g in item.genres) / math.sqrt(len(item.genres))
