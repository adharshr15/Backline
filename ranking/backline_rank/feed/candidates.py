"""Feed candidates for one user at as_of, from four sources:

  network  the shipped Home feed's three pools (feedMerge order), reproduced from state
  als      live items of the profiles ALS predicts the user would engage with
  content  live items closest to the user's genre history (cosine)
  popular  most-engaged live items of the last week in the user's scenes, then overall
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime

import numpy as np
from scipy import sparse

from .explore import merge_feed
from .world import Item, State, UserView, genre_sim

POOL_SIZE = 200  # homeFeed.ts
K_ALS_PROFILES, K_CONTENT, K_POPULAR_LOCAL, K_POPULAR_GLOBAL = 30, 100, 50, 20
SOURCES = ("network", "als", "content", "popular")


@dataclass
class Candidate:
    item: Item
    sources: set[str] = field(default_factory=set)
    activity: datetime | None = None  # Home-feed activity time when it came from the network pools
    followed_reposters: int = 0


class ALS:
    """Implicit-feedback ALS (Hu, Koren & Volinsky 2008) on user x profile interactions:
    follows (1), RSVPs/reposts of a show -> its lineup, venue and creator (1),
    likes/comments of a post -> its owner (0.5)."""

    def __init__(self, state: State, factors: int = 48, iterations: int = 15, regularization: float = 0.05,
                 alpha: float = 10.0, seed: int = 670):
        from implicit.cpu.als import AlternatingLeastSquares

        world = state.world
        self.users = {u: i for i, u in enumerate(sorted(world.users))}
        self.profiles = {p: i for i, p in enumerate(sorted(world.profile_city))}
        weights: dict[tuple[int, int], float] = defaultdict(float)
        for u, ui in self.users.items():
            for p in state.follows.get(u, ()):
                if p in self.profiles:
                    weights[ui, self.profiles[p]] += 1.0
            for e in state.history.get(u, ()):
                item = world.items.get(e.target)
                if item is None:
                    continue
                w = 1.0 if item.type == "show" else 0.5
                for p in item.related:
                    if p in self.profiles:
                        weights[ui, self.profiles[p]] += w
        rows, cols = zip(*weights) if weights else ((), ())
        m = sparse.csr_matrix((alpha * np.fromiter(weights.values(), float), (rows, cols)),
                              shape=(len(self.users), len(self.profiles)))
        self.model = AlternatingLeastSquares(factors=factors, iterations=iterations, regularization=regularization,
                                             random_state=seed, num_threads=1)
        from threadpoolctl import threadpool_limits

        with threadpool_limits(1, "blas"):  # implicit's recommendation; avoids oversubscription
            self.model.fit(m, show_progress=False)
        self.uf, self.pf = np.asarray(self.model.user_factors), np.asarray(self.model.item_factors)
        self.profile_keys = sorted(self.profiles, key=self.profiles.get)

    def score(self, user: str, profiles) -> float:
        ui = self.users.get(user)
        idx = [self.profiles[p] for p in profiles if p in self.profiles]
        if ui is None or not idx:
            return float("nan")
        return float(np.max(self.pf[idx] @ self.uf[ui]))

    def top_profiles(self, user: str, n: int, exclude: set[str]) -> list[str]:
        ui = self.users.get(user)
        if ui is None:
            return []
        s = self.pf @ self.uf[ui]
        out = []
        for j in np.argsort(-s):
            p = self.profile_keys[j]
            if p not in exclude and p != user:
                out.append(p)
                if len(out) == n:
                    break
        return out


class CandidateIndex:
    """Per-state lookups shared by every user's candidate generation."""

    def __init__(self, state: State):
        self.state = state
        self.live = sorted(state.live, key=lambda i: (-i.created.timestamp(), i.key))
        self.by_related: dict[str, list[Item]] = defaultdict(list)
        self.by_city: dict[str, list[Item]] = defaultdict(list)
        for it in self.live:
            self.by_city[it.city].append(it)
            for p in it.related:
                self.by_related[p].append(it)
        live_keys = {i.key for i in self.live}
        self.live_reposts = {s: r for s, r in state.reposts.items() if s in live_keys}
        hot = sorted(self.live, key=lambda i: (-state.engagement_recent[i.key], i.key))
        self.popular_global = [i for i in hot if state.engagement_recent[i.key] > 0][:K_POPULAR_GLOBAL]
        self.popular_by_city = {c: sorted(items, key=lambda i: (-state.engagement_recent[i.key], i.key))
                                for c, items in self.by_city.items()}

    def network(self, user: UserView) -> list[tuple[str, datetime, int]]:
        """The Home feed's pools, merged newest-first: (item key, activity, followed reposters)."""
        followed = user.follows
        graph = followed | {user.key}

        def surfaced(show: Item) -> bool:
            return show.city in user.scenes or bool(show.related & graph)

        reposts = [(s, who, t) for s, rs in self.live_reposts.items() for t, who in rs if who in followed]
        reposts.sort(key=lambda r: -r[2].timestamp())
        reposts = reposts[:POOL_SIZE]
        reposted_shows = {s for s, _, _ in reposts}
        posts, shows = [], []
        for it in self.live:  # newest first
            if it.type == "post":
                if len(posts) < POOL_SIZE and (it.owner in graph or it.city in user.scenes or (
                        it.show and (surfaced(self.state.world.items[it.show]) or it.show in reposted_shows))):
                    posts.append((it.key, it.created))
            elif len(shows) < POOL_SIZE and surfaced(it):
                shows.append((it.key, it.created))
        counts = defaultdict(int)
        for s, _, _ in reposts:
            counts[s] += 1
        return [(k, t, counts.get(k, 0)) for k, t in merge_feed(posts, shows, reposts)]

    def candidates(self, user: UserView, als: ALS | None) -> list[Candidate]:
        world = self.state.world
        out: dict[str, Candidate] = {}

        def add(item: Item, source: str) -> Candidate:
            c = out.get(item.key) or out.setdefault(item.key, Candidate(item))
            c.sources.add(source)
            return c

        for key, t, n_reposts in self.network(user):
            c = add(world.items[key], "network")
            c.activity, c.followed_reposters = t, n_reposts
        if als is not None:
            for p in als.top_profiles(user.key, K_ALS_PROFILES, user.follows):
                for it in self.by_related.get(p, [])[:10]:
                    add(it, "als")
        if user.genres:
            scored = [(genre_sim(user, it), it) for it in self.live]
            scored = [x for x in scored if x[0] > 0]
            scored.sort(key=lambda x: (-x[0], x[1].key))
            for _, it in scored[:K_CONTENT]:
                add(it, "content")
        local = [it for c in sorted(user.scenes) for it in self.popular_by_city.get(c, [])[:K_POPULAR_LOCAL]]
        for it in local + self.popular_global:
            add(it, "popular")
        return list(out.values())
