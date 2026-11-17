"""Python ports of the shipped feed orderings, used as baselines:

  score_post / rank_posts  backend/src/lib/postRanking.ts (Explore), line for line;
                           parity is pinned by tests ported from postRanking.unit.test.ts
  merge_feed               backend/src/lib/feedMerge.ts (Home: newest activity first)
  block_rerank             the per-owner cap of rank_posts on its own, for any ordering
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, replace
from datetime import datetime

WEIGHTS = {"local": 3, "followedOwner": 2, "followedScene": 1, "genreMatch": 1}
BLOCK_SIZE = 9
ROW_SIZE = 3
MAX_RANKED = 450
PER_OWNER_PER_BLOCK = 2
DECAY_DAYS = 14
ENGAGEMENT_WEIGHT = 0.5
DAY_S = 86_400


@dataclass(frozen=True)
class PostCandidate:
    id: str
    owner_key: str
    created_at: datetime
    likes: int = 0
    comments: int = 0
    signals: dict = field(default_factory=dict)


def score_post(post: PostCandidate, now: datetime) -> float:
    age_days = max(0.0, (now - post.created_at).total_seconds() / DAY_S)
    score = sum(w for k, w in WEIGHTS.items() if post.signals.get(k))
    return score + ENGAGEMENT_WEIGHT * math.log1p(post.likes + 2 * post.comments) - age_days / DECAY_DAYS


def block_rerank(ordered: list, owner_of, block_size: int = BLOCK_SIZE, per_owner: int = PER_OWNER_PER_BLOCK,
                 limit: int | None = None) -> list:
    """Fill blocks in order, at most `per_owner` per owner per block; relax the cap rather than
    leave a block short. Nothing is dropped, only deferred."""
    pending, out = list(ordered), []
    while pending and (limit is None or len(out) < limit):
        block, deferred, counts = [], [], {}
        for x in pending:
            o = owner_of(x)
            if len(block) == block_size or counts.get(o, 0) >= per_owner:
                deferred.append(x)
                continue
            counts[o] = counts.get(o, 0) + 1
            block.append(x)
        if len(block) < block_size:
            take = deferred[:block_size - len(block)]  # deferred.splice(0, n)
            block += take
            deferred = deferred[len(take):]
        out += block
        pending = deferred
    return out


def rank_posts(candidates: list[PostCandidate], now: datetime) -> list[PostCandidate]:
    by_id: dict[str, PostCandidate] = {}
    for c in candidates:
        seen = by_id.get(c.id)
        if seen is None:
            by_id[c.id] = c
        else:
            merged = {k: bool(seen.signals.get(k) or c.signals.get(k)) for k in WEIGHTS}
            by_id[c.id] = replace(seen, signals=merged)
    scored = sorted(by_id.values(), key=lambda p: (-score_post(p, now), p.id))
    out = block_rerank(scored, lambda p: p.owner_key, limit=MAX_RANKED)
    capped = min(len(out), MAX_RANKED)
    return out[:capped - capped % ROW_SIZE]


def merge_feed(posts: list[tuple[str, datetime]], show_creations: list[tuple[str, datetime]],
               reposts: list[tuple[str, str, datetime]]) -> list[tuple[str, datetime]]:
    """(key, activity time) newest first; a show appears once, at its latest activity.
    posts/show_creations: (item key, time); reposts: (show key, reposter key, time)."""
    entries = {k: t for k, t in posts}
    announced = dict(show_creations)
    latest: dict[str, datetime] = {}
    for show, _, t in reposts:
        if show not in latest or t > latest[show]:
            latest[show] = t
    for show in set(announced) | set(latest):
        created, rep = announced.get(show), latest.get(show)
        entries[show] = rep if rep is not None and (created is None or rep > created) else created
    return sorted(entries.items(), key=lambda kv: (-kv[1].timestamp(), kv[0]))
