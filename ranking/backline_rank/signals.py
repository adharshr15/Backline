"""Behavioural signals from the interaction log, as of a point in time: what the app's
database would hold then (follower counts, RSVPs, saves, the follow graph).

Only events with t <= as_of are used, so the same class serves search (as_of = corpus
`now`) and the feed's temporal split (as_of = split time)."""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime

from .corpus import SearchDoc

ENGAGEMENT = {"RSVP", "SAVE", "REPOST", "LIKE", "COMMENT"}


def _ts(s: str) -> datetime:
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def _key(ref: dict) -> str:
    return f"{ref['type'].lower()}:{ref['id']}"


class Signals:
    def __init__(self, events: list[dict], as_of: str | datetime):
        cutoff = _ts(as_of) if isinstance(as_of, str) else as_of
        self.followers: Counter[str] = Counter()
        self.engagement: Counter[str] = Counter()
        self.follows: dict[str, set[str]] = defaultdict(set)  # actor key -> followed keys
        for e in events:
            if _ts(e["t"]) > cutoff:
                continue
            target = _key(e["target"])
            if e["action"] == "FOLLOW":
                self.followers[target] += 1
                self.follows[_key(e["actor"])].add(target)
            elif e["action"] in ENGAGEMENT:
                self.engagement[target] += 1
        self._two_hop: dict[str, set[str]] = {}

    def _related(self, doc: SearchDoc) -> set[str]:
        """The doc plus, for shows, its lineup and venue: following any of them counts."""
        keys = {doc.key}
        if doc.type == "show":
            keys |= {f"band:{b}" for b in doc.meta.get("lineup", [])}
            if doc.meta.get("venueId"):
                keys.add(f"venue:{doc.meta['venueId']}")
        return keys

    def hops(self, viewer_id: str, doc: SearchDoc) -> int:
        """1 if the viewer follows it, 2 if someone they follow does, else 0."""
        me = f"user:{viewer_id}"
        related = self._related(doc)
        direct = self.follows.get(me, set())
        if direct & related:
            return 1
        if me not in self._two_hop:
            self._two_hop[me] = set().union(*(self.follows.get(k, set()) for k in direct)) if direct else set()
        return 2 if self._two_hop[me] & related else 0
