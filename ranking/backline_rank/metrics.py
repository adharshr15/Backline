"""Ranking metrics over graded labels (0-4). Unjudged documents count as non-relevant.

NDCG uses exponential gain 2^rel - 1 (Burges et al.), equal to ranx's `ndcg_burges`.
Binary metrics (MRR, recall) treat label >= min_rel as relevant.
"""
from __future__ import annotations

import math


def dcg(gains: list[float], k: int) -> float:
    return sum(g / math.log2(i + 2) for i, g in enumerate(gains[:k]))


def ndcg(run: list[str], qrels: dict[str, int], k: int = 10) -> float:
    ideal = dcg(sorted((2**r - 1 for r in qrels.values()), reverse=True), k)
    if ideal == 0:
        return 0.0
    return dcg([2 ** qrels.get(d, 0) - 1 for d in run], k) / ideal


def mrr(run: list[str], qrels: dict[str, int], min_rel: int = 2, k: int | None = None) -> float:
    for i, d in enumerate(run[:k] if k else run):
        if qrels.get(d, 0) >= min_rel:
            return 1 / (i + 1)
    return 0.0


def recall(run: list[str], qrels: dict[str, int], k: int = 50, min_rel: int = 2) -> float:
    rel = {d for d, r in qrels.items() if r >= min_rel}
    if not rel:
        return 0.0
    return len(rel & set(run[:k])) / len(rel)


def judged_at(run: list[str], qrels: dict[str, int], k: int = 10) -> float:
    """Fraction of the top k that has a label; low values mean the pool missed this system."""
    top = run[:k]
    return sum(d in qrels for d in top) / len(top) if top else 1.0
