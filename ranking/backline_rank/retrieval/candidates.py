"""First-stage candidates: the union of each retriever's top-k, remembering every
source's rank and score (the LTR model sees them as features)."""
from __future__ import annotations

from dataclasses import dataclass, field

from .bm25f import BM25F
from .embed import EmbeddingIndex
from .trigram import TrigramIndex


@dataclass
class Candidate:
    doc: int
    ranks: dict[str, int] = field(default_factory=dict)
    scores: dict[str, float] = field(default_factory=dict)


def candidates(query: str, bm25f: BM25F, trigram: TrigramIndex | None, embed: EmbeddingIndex | None,
               k_bm25: int = 100, k_trigram: int = 50, k_embed: int = 50,
               types: set[str] | None = None) -> list[Candidate]:
    sources = [("bm25f", bm25f.search(query, k_bm25, types))]
    if trigram is not None:
        sources.append(("trigram", trigram.search(query, k_trigram, types)))
    if embed is not None:
        sources.append(("embed", embed.search(query, k_embed, types)))
    by_doc: dict[int, Candidate] = {}
    for name, hits in sources:
        for rank, (doc, score) in enumerate(hits, start=1):
            c = by_doc.setdefault(doc, Candidate(doc))
            c.ranks[name] = rank
            c.scores[name] = score
    return list(by_doc.values())
