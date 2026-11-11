"""In-memory pg_trgm: the same trigrams and similarity Postgres computes, over the same
name columns the planned GIN indexes cover, so offline experiments match the database.

    similarity(q, n)      = |T(q) & T(n)| / |T(q) | T(n)|    (pg `similarity`, `%`)
    word_similarity(q, n) ~ |T(q) & T(n)| / |T(q)|           (upper bound of pg `<%`)

A doc's score is the best over its names of max(similarity, word_similarity), so both
"mohwak" (typo of one word) and "mohawk ghost houston" (name plus extra words) match.
"""
from __future__ import annotations

import re

import numpy as np
from scipy import sparse

from ..corpus import SearchDoc
from ..text import fold

_ALNUM = re.compile(r"[a-z0-9]+")
THRESHOLD = 0.3  # pg_trgm.similarity_threshold default


def pg_trigrams(s: str) -> set[str]:
    out: set[str] = set()
    for w in _ALNUM.findall(fold(s)):
        padded = f"  {w} "
        out.update(padded[i:i + 3] for i in range(len(padded) - 2))
    return out


class TrigramIndex:
    def __init__(self, docs: list[SearchDoc]):
        self.docs = docs
        self.types = np.array([d.type for d in docs])
        self.unit_doc: list[int] = []
        grams: list[set[str]] = []
        for i, d in enumerate(docs):
            for name in d.names:
                g = pg_trigrams(name)
                if g:
                    self.unit_doc.append(i)
                    grams.append(g)
        self.vocab: dict[str, int] = {}
        rows, cols = [], []
        for u, g in enumerate(grams):
            for t in g:
                rows.append(u)
                cols.append(self.vocab.setdefault(t, len(self.vocab)))
        self.m = sparse.csr_matrix((np.ones(len(rows)), (rows, cols)), shape=(len(grams), len(self.vocab)))
        self.unit_size = np.array([len(g) for g in grams], dtype=float)
        self.unit_doc_arr = np.array(self.unit_doc, dtype=int)

    def unit_scores(self, query: str) -> tuple[np.ndarray, np.ndarray]:
        """(similarity, word_similarity) per name unit."""
        q = pg_trigrams(query)
        if not q:
            z = np.zeros(len(self.unit_doc))
            return z, z
        cols = [self.vocab[t] for t in q if t in self.vocab]
        shared = np.asarray(self.m[:, cols].sum(axis=1)).ravel() if cols else np.zeros(len(self.unit_doc))
        sim = shared / (len(q) + self.unit_size - shared)
        wsim = shared / len(q)
        return sim, wsim

    def doc_scores(self, query: str) -> tuple[np.ndarray, np.ndarray]:
        """Best (similarity, word_similarity) per doc over its names."""
        sim, wsim = self.unit_scores(query)
        n = len(self.docs)
        best_sim, best_wsim = np.zeros(n), np.zeros(n)
        np.maximum.at(best_sim, self.unit_doc_arr, sim)
        np.maximum.at(best_wsim, self.unit_doc_arr, wsim)
        return best_sim, best_wsim

    def search(self, query: str, k: int = 50, types: set[str] | None = None,
               threshold: float = THRESHOLD) -> list[tuple[int, float]]:
        sim, wsim = self.doc_scores(query)
        s = np.maximum(sim, wsim)
        if types:
            s = np.where(np.isin(self.types, list(types)), s, 0.0)
        hits = np.flatnonzero(s >= threshold)
        top = hits[np.lexsort((hits, -s[hits]))][:k]
        return [(int(i), float(s[i])) for i in top]
