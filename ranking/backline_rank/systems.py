"""The search baselines, each a function query -> ranked [(doc key, score)].

    bm25f            BM25F alone
    trigram          pg_trgm name similarity alone
    embed            MiniLM cosine alone
    bm25f+trigram    reciprocal rank fusion of the two
    bm25f+embed      reciprocal rank fusion of the two

The production heuristic ("legacy") is not ported here: it is measured through the
real Express /search endpoint so the baseline cannot drift from the shipped code.
"""
from __future__ import annotations

from .corpus import SearchDoc
from .retrieval.bm25f import BM25F
from .retrieval.embed import EmbeddingIndex
from .retrieval.trigram import TrigramIndex

Ranked = list[tuple[str, float]]
RRF_K = 60
DEPTH = 100


def rrf(runs: list[Ranked], k: int = RRF_K) -> Ranked:
    """Reciprocal rank fusion (Cormack et al., 2009); ties keep first-seen order."""
    score: dict[str, float] = {}
    for run in runs:
        for rank, (key, _) in enumerate(run, start=1):
            score[key] = score.get(key, 0.0) + 1 / (k + rank)
    return sorted(score.items(), key=lambda kv: -kv[1])


class Systems:
    def __init__(self, docs: list[SearchDoc], embed: EmbeddingIndex | None = None):
        self.docs = docs
        self.bm25f = BM25F(docs)
        self.trigram = TrigramIndex(docs)
        self.embed = embed

    def _keys(self, hits: list[tuple[int, float]]) -> Ranked:
        return [(self.docs[i].key, s) for i, s in hits]

    @property
    def names(self) -> list[str]:
        base = ["bm25f", "trigram", "bm25f+trigram"]
        return base + (["embed", "bm25f+embed"] if self.embed else [])

    def run(self, name: str, query: str, k: int = DEPTH) -> Ranked:
        match name:
            case "bm25f":
                return self._keys(self.bm25f.search(query, k))
            case "trigram":
                return self._keys(self.trigram.search(query, k))
            case "embed":
                return self._keys(self.embed.search(query, k))
            case "bm25f+trigram":
                return rrf([self.run("bm25f", query, k), self.run("trigram", query, k)])[:k]
            case "bm25f+embed":
                return rrf([self.run("bm25f", query, k), self.run("embed", query, k)])[:k]
        raise ValueError(f"unknown system {name!r}")
