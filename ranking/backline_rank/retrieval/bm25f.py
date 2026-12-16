"""BM25F (Robertson & Zaragoza, 2009) over SearchDoc fields.

Per field f, term frequencies are length-normalized with their own b_f, weighted by
w_f and summed into one pseudo term frequency, which is then saturated once:

    tf~(t, d) = sum_f  w_f * tf_f(t, d) / (1 - b_f + b_f * len_f(d) / avglen_f)
    score(q, d) = sum_{t in q}  idf(t) * tf~(t, d) / (k1 + tf~(t, d))

rank_bm25 only implements single-field BM25, hence this small sparse-matrix version.
"""
from __future__ import annotations

from collections import Counter

import numpy as np
from scipy import sparse

from ..corpus import SearchDoc
from ..text import tokenize

DEFAULT_WEIGHTS = {"name": 3.0, "genre": 1.5, "craft": 1.5, "category": 1.5, "kind": 1.0, "location": 1.0,
                   "notes": 0.6, "bio": 0.5}
DEFAULT_B = {"name": 0.3, "genre": 0.3, "craft": 0.3, "category": 0.3, "kind": 0.0, "location": 0.0}
K1 = 1.2


class BM25F:
    def __init__(self, docs: list[SearchDoc], weights: dict[str, float] | None = None,
                 b: dict[str, float] | None = None, k1: float = K1, default_b: float = 0.75):
        self.docs = docs
        self.k1 = k1
        self.weights = dict(DEFAULT_WEIGHTS if weights is None else weights)
        b = {**DEFAULT_B, **(b or {})}
        self.types = np.array([d.type for d in docs])

        fields = sorted({f for d in docs for f in d.fields})
        tokens = {f: [tokenize(d.fields.get(f, "")) for d in docs] for f in fields}
        self.vocab: dict[str, int] = {}
        for f in fields:
            for toks in tokens[f]:
                for t in toks:
                    self.vocab.setdefault(t, len(self.vocab))

        n, v = len(docs), len(self.vocab)
        self.field_tf: dict[str, sparse.csc_matrix] = {}
        seen = sparse.csr_matrix((n, v))
        for f in fields:
            lens = np.array([len(t) for t in tokens[f]], dtype=float)
            avg = lens[lens > 0].mean() if (lens > 0).any() else 1.0
            bf = b.get(f, default_b)
            norm = 1 - bf + bf * lens / avg
            rows, cols, vals = [], [], []
            for i, toks in enumerate(tokens[f]):
                for t, c in Counter(toks).items():
                    rows.append(i)
                    cols.append(self.vocab[t])
                    vals.append(c / norm[i])
            m = sparse.csr_matrix((vals, (rows, cols)), shape=(n, v))
            self.field_tf[f] = m.tocsc()
            seen = seen + (m > 0)
        df = np.asarray((seen > 0).sum(axis=0)).ravel()
        self.idf = np.log(1 + (n - df + 0.5) / (df + 0.5))
        self.combined = sum((self.field_tf[f] * w for f, w in self.weights.items() if f in self.field_tf and w),
                            sparse.csc_matrix((n, v)))

    def _query_cols(self, query: str) -> np.ndarray:
        return np.array(sorted({self.vocab[t] for t in tokenize(query) if t in self.vocab}), dtype=int)

    def _saturate(self, m: sparse.csc_matrix, cols: np.ndarray) -> np.ndarray:
        sub = m[:, cols].tocoo()
        vals = self.idf[cols][sub.col] * sub.data / (self.k1 + sub.data)
        return np.bincount(sub.row, weights=vals, minlength=m.shape[0])

    def scores(self, query: str) -> np.ndarray:
        cols = self._query_cols(query)
        if cols.size == 0:
            return np.zeros(len(self.docs))
        return self._saturate(self.combined, cols)

    def search(self, query: str, k: int = 100, types: set[str] | None = None) -> list[tuple[int, float]]:
        s = self.scores(query)
        if types:
            s = np.where(np.isin(self.types, list(types)), s, 0.0)
        hits = np.flatnonzero(s > 0)
        top = hits[np.lexsort((hits, -s[hits]))][:k]  # score desc, doc index asc for ties
        return [(int(i), float(s[i])) for i in top]

    def field_scores(self, query: str, doc_idx: list[int]) -> dict[str, np.ndarray]:
        """Single-field BM25 per field for the given docs (LTR features)."""
        cols = self._query_cols(query)
        out = {}
        for f, m in self.field_tf.items():
            out[f] = (self._saturate(m, cols)[doc_idx] if cols.size else np.zeros(len(doc_idx)))
        return out
