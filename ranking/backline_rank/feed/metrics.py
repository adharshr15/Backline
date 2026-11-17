"""Feed metrics beyond NDCG: recall, catalog coverage and diversity of the top k."""
from __future__ import annotations

from itertools import combinations


def recall(run: list[str], relevant: set[str], k: int) -> float:
    return len(relevant & set(run[:k])) / len(relevant) if relevant else 0.0


def coverage(runs: list[list[str]], k: int, catalog: int) -> float:
    """Share of the catalog that appears in anyone's top k."""
    return len({x for r in runs for x in r[:k]}) / catalog if catalog else 0.0


def intra_list_diversity(run: list[str], genres: dict[str, set[str]], k: int = 10) -> float:
    """Mean pairwise genre Jaccard distance in the top k (items without genres skipped)."""
    top = [genres[x] for x in run[:k] if genres.get(x)]
    pairs = list(combinations(top, 2))
    if not pairs:
        return 0.0
    return sum(1 - len(a & b) / len(a | b) for a, b in pairs) / len(pairs)


def owner_diversity(run: list[str], owner: dict[str, str], k: int = 10) -> float:
    top = run[:k]
    return len({owner[x] for x in top}) / len(top) if top else 0.0
