"""Serving-side rankers, shared by the FastAPI service and its tests.

SearchRanker: first-stage candidates -> features -> LambdaMART score.
FeedRanker:   the caller's Home-feed pools (+ optional ALS/content/popular expansion)
              -> features -> LightGBM engagement probability -> per-owner block cap.

Both only return ranked keys and scores; the backend owns auth, visibility re-checks
and hydration.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

import numpy as np

from . import features as F
from .corpus import SearchDoc
from .feed.candidates import ALS, Candidate, CandidateIndex
from .feed.explore import block_rerank
from .feed.features import FEATURES as FEED_FEATURES, featurize as feed_featurize
from .feed.world import State, World
from .retrieval.candidates import candidates as first_stage
from .systems import Systems


@dataclass
class Hit:
    type: str
    id: str
    score: float | None  # None: not scored (unknown to the ranker), kept in caller order


class SearchRanker:
    def __init__(self, systems: Systems, featurizer: F.Featurizer, model, feature_names: list[str]):
        self.systems, self.featurizer, self.model = systems, featurizer, model
        self.cols = [F.FEATURES.index(f) for f in feature_names]
        self.users = {d.id: d for d in systems.docs if d.type == "user"}
        missing = set(feature_names) - set(F.FEATURES)
        if missing:
            raise ValueError(f"model expects unknown features: {sorted(missing)}")

    def viewer_context(self, viewer: dict | None, city: str | None) -> dict:
        v = dict(viewer or {})
        if v.get("type", "user") != "user":
            v["id"] = None  # follow graph features are defined for users only
        if not v.get("city"):
            doc = self.users.get(v.get("id") or "")
            v["city"] = city or (doc.city if doc else None)
        return v

    def search(self, q: str, viewer: dict | None = None, types: set[str] | None = None, city: str | None = None,
               state: str | None = None, limit: int = 20, offset: int = 0) -> tuple[list[Hit], int, dict[str, int]]:
        q = (q or "").strip()
        if not q:
            return [], 0, {}
        cands = [c.doc for c in first_stage(q, self.systems.bm25f, self.systems.trigram, self.systems.embed,
                                            types=types)]
        docs: list[SearchDoc] = self.systems.docs
        if city:
            cands = [i for i in cands if (docs[i].city or "").lower() == city.lower()]
        if state:
            cands = [i for i in cands if (docs[i].state or "").lower() == state.lower()]
        if not cands:
            return [], 0, {}
        X = self.featurizer.featurize(q, self.viewer_context(viewer, city), cands)[:, self.cols]
        scores = self.model.predict(X)
        order = sorted(range(len(cands)), key=lambda i: (-scores[i], docs[cands[i]].key))
        page = order[offset:offset + limit]
        counts: dict[str, int] = {}
        for i in cands:
            counts[docs[i].type] = counts.get(docs[i].type, 0) + 1
        return [Hit(docs[cands[i]].type, docs[cands[i]].id, float(scores[i])) for i in page], len(order), counts


class FeedRanker:
    """Ranks against one cached state snapshot (refreshed by reload()), so an asOf-pinned
    cursor sees the same order on every page."""

    def __init__(self, world: World, model, feature_names: list[str], as_of: datetime | None = None):
        if feature_names != FEED_FEATURES:
            raise ValueError("feed model was trained on a different feature list")
        self.world, self.model = world, model
        self.reload(as_of or world.now)

    def reload(self, as_of: datetime) -> None:
        self.state: State = self.world.state(as_of)
        self.index = CandidateIndex(self.state)
        self.als = ALS(self.state)

    def rank(self, viewer_key: str, pool: list[str] | None = None, expand: bool = True,
             limit: int | None = None) -> list[Hit]:
        """pool: item keys the backend already gathered ("post:<id>", "show:<id>").
        Unknown keys keep their pool order after everything the model scored."""
        known_user = viewer_key in self.world.users
        user = self.state.user(viewer_key) if known_user else None
        cands: dict[str, Candidate] = {}
        if user is not None and expand:
            for c in self.index.candidates(user, self.als):
                cands[c.item.key] = c
        for key in pool or []:
            item = self.world.items.get(key)
            if item is not None:
                cands.setdefault(key, Candidate(item)).sources.add("network")
        unknown = [k for k in (pool or []) if k not in cands]
        if user is None or not cands:
            return [Hit(*k.split(":", 1), None) for k in pool or []][:limit]
        cl = list(cands.values())
        X = feed_featurize(self.state, user, cl, self.als)
        p = self.model.predict(X)
        ranked = sorted(range(len(cl)), key=lambda i: (-p[i], cl[i].item.key))
        ordered = block_rerank([cl[i] for i in ranked], lambda c: c.item.owner)
        score = {cl[i].item.key: float(p[i]) for i in range(len(cl))}
        hits = [Hit(*c.item.key.split(":", 1), score[c.item.key]) for c in ordered]
        hits += [Hit(*k.split(":", 1), None) for k in unknown]
        return hits[:limit] if limit else hits
