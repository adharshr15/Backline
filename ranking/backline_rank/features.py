"""Learning-to-rank features for (query, viewer, candidate doc).

Grouped for ablations. Everything here is available at serving time: query text,
the viewer's profile and follow graph, and public counts. Query intent labels and
the generator's hidden taste profiles are never used. Missing values are NaN
(LightGBM handles them; RankSVM imputes).
"""
from __future__ import annotations

import math
from datetime import datetime

import numpy as np

from .corpus import KIND_WORDS, SearchDoc
from .retrieval.bm25f import BM25F
from .retrieval.embed import EmbeddingIndex
from .retrieval.trigram import TrigramIndex
from .signals import Signals
from .text import fold, tokenize

BM25_FIELDS = ("name", "genre", "craft", "category", "location", "bio", "notes")
GROUPS: dict[str, list[str]] = {
    "lexical": ["bm25f", *(f"bm25_{f}" for f in BM25_FIELDS), "exact_name", "name_prefix", "query_in_name",
                "name_in_query", "query_len"],
    "trigram": ["trgm_sim", "trgm_word_sim"],
    "semantic": ["embed_cos"],
    "location": ["same_city", "same_state", "distance_km", "query_city_match", "query_city_mismatch"],
    "popularity": ["log_followers", "log_engagement"],
    "social": ["follow_hops"],
    "item": ["is_user", "is_band", "is_venue", "is_show", "is_listing", "query_kind_match", "days_until",
             "log_price"],
}
FEATURES: list[str] = [f for fs in GROUPS.values() for f in fs]
TYPES = ("user", "band", "venue", "show", "listing")
KIND_TOKENS = {t: set(tokenize(w)) for t, w in KIND_WORDS.items()}


def columns(drop: set[str] = frozenset()) -> list[str]:
    return [f for g, fs in GROUPS.items() if g not in drop for f in fs]


def haversine_km(lat1, lng1, lat2, lng2) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371 * math.asin(math.sqrt(a))


class Featurizer:
    def __init__(self, docs: list[SearchDoc], bm25f: BM25F, trigram: TrigramIndex, embed: EmbeddingIndex | None,
                 signals: Signals, cities: list[dict], now: datetime | None = None):
        self.docs, self.bm25f, self.trigram, self.embed, self.signals = docs, bm25f, trigram, embed, signals
        self.city = {c["name"]: c for c in cities}
        self.city_names = {fold(c["name"]): c["name"] for c in cities}
        self.now = now
        self.folded_names = [[fold(n) for n in d.names] for d in docs]

    def _query_cities(self, query: str) -> set[str]:
        q = f" {' '.join(tokenize(query))} "
        return {name for folded, name in self.city_names.items() if f" {' '.join(tokenize(folded))} " in q}

    def featurize(self, query: str, viewer: dict, doc_idx: list[int]) -> np.ndarray:
        n = len(doc_idx)
        X = np.full((n, len(FEATURES)), np.nan)
        col = {f: i for i, f in enumerate(FEATURES)}
        idx = np.asarray(doc_idx, dtype=int)

        X[:, col["bm25f"]] = self.bm25f.scores(query)[idx]
        fs = self.bm25f.field_scores(query, list(idx))
        for f in BM25_FIELDS:
            X[:, col[f"bm25_{f}"]] = fs[f] if f in fs else 0.0
        sim, wsim = self.trigram.doc_scores(query)
        X[:, col["trgm_sim"]], X[:, col["trgm_word_sim"]] = sim[idx], wsim[idx]
        if self.embed is not None:
            X[:, col["embed_cos"]] = self.embed.scores(query)[idx]

        q = fold(query).strip()
        q_tokens = set(tokenize(query))
        q_cities = self._query_cities(query)
        q_kinds = {t for t, toks in KIND_TOKENS.items() if q_tokens & toks}
        vc = self.city.get(viewer.get("city") or "")
        for r, i in enumerate(idx):
            d = self.docs[i]
            names = self.folded_names[i]
            X[r, col["exact_name"]] = float(any(q == nm for nm in names))
            X[r, col["name_prefix"]] = float(any(nm.startswith(q) for nm in names)) if q else 0.0
            X[r, col["query_in_name"]] = float(any(q in nm for nm in names)) if q else 0.0
            X[r, col["name_in_query"]] = float(any(len(nm) >= 3 and nm in q for nm in names))
            X[r, col["query_len"]] = len(q_tokens)

            X[r, col["same_city"]] = float(vc is not None and d.city == vc["name"])
            X[r, col["same_state"]] = float(vc is not None and d.state == vc["state"])
            if vc is not None and d.lat is not None:
                X[r, col["distance_km"]] = haversine_km(vc["lat"], vc["lng"], d.lat, d.lng)
            X[r, col["query_city_match"]] = float(d.city in q_cities)
            X[r, col["query_city_mismatch"]] = float(bool(q_cities) and d.city not in q_cities)

            X[r, col["log_followers"]] = math.log1p(self.signals.followers.get(d.key, 0))
            X[r, col["log_engagement"]] = math.log1p(self.signals.engagement.get(d.key, 0))
            X[r, col["follow_hops"]] = self.signals.hops(viewer["id"], d) if viewer.get("id") else 0

            for t in TYPES:
                X[r, col[f"is_{t}"]] = float(d.type == t)
            X[r, col["query_kind_match"]] = (1.0 if d.type in q_kinds else -1.0 if q_kinds else 0.0)
            if d.type == "show" and self.now is not None and d.meta.get("date"):
                when = datetime.fromisoformat(d.meta["date"].replace("Z", "+00:00"))
                X[r, col["days_until"]] = (when - self.now).total_seconds() / 86400
            if d.meta.get("price") is not None:
                X[r, col["log_price"]] = math.log1p(d.meta["price"])
        return X
