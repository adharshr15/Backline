"""Features for (user, feed candidate) at as_of. All come from state the app holds at
as_of; nothing reads the generator's hidden taste profiles."""
from __future__ import annotations

import math

import numpy as np

from ..features import haversine_km
from .candidates import ALS, SOURCES, Candidate
from .explore import PostCandidate, score_post
from .world import State, UserView, genre_sim

FEATURES = [
    "is_show", *(f"src_{s}" for s in SOURCES), "als_score", "genre_sim", "same_city", "scene_followed",
    "distance_km", "owner_followed", "related_followed", "related_two_hop", "followed_reposters",
    "owner_affinity", "already_engaged", "on_engaged_show", "item_age_days", "days_until", "log_engagement",
    "log_engagement_7d", "owner_log_followers", "user_log_activity", "user_log_follows", "explore_score",
]
COL = {f: i for i, f in enumerate(FEATURES)}
DAY_S = 86_400


def explore_candidate(state: State, user: UserView, c: Candidate, followed_genres: set[str]) -> PostCandidate:
    """An item as the Explore heuristic sees it (shows: RSVPs as likes, reposts as comments)."""
    it = c.item
    total = state.engagement.get(it.key, 0)
    comments = len(state.reposts.get(it.key, ())) if it.type == "show" else state.comments.get(it.key, 0)
    likes = max(0, total - comments)
    return PostCandidate(it.key, it.owner, it.created, likes, comments, {
        "local": it.city == user.city,
        "followedOwner": it.owner in user.follows,
        "followedScene": it.city in user.scenes,
        "genreMatch": bool(it.genres & followed_genres),
    })


def followed_genres(state: State, user: UserView) -> set[str]:
    return {g for p in user.follows for g in state.world.profile_genres.get(p, ())}


def featurize(state: State, user: UserView, cands: list[Candidate], als: ALS | None) -> np.ndarray:
    world = state.world
    X = np.full((len(cands), len(FEATURES)), np.nan)
    two_hop = set().union(*(state.follows.get(p, set()) for p in user.follows)) if user.follows else set()
    fg = followed_genres(state, user)
    uc = world.cities.get(user.city)
    for r, c in enumerate(cands):
        it = c.item
        x = X[r]
        x[COL["is_show"]] = float(it.type == "show")
        for s in SOURCES:
            x[COL[f"src_{s}"]] = float(s in c.sources)
        if als is not None:
            x[COL["als_score"]] = als.score(user.key, it.related)
        x[COL["genre_sim"]] = genre_sim(user, it)
        x[COL["same_city"]] = float(it.city == user.city)
        x[COL["scene_followed"]] = float(it.city in user.scenes)
        ic = world.cities.get(it.city)
        if uc and ic:
            x[COL["distance_km"]] = haversine_km(uc["lat"], uc["lng"], ic["lat"], ic["lng"])
        x[COL["owner_followed"]] = float(it.owner in user.follows)
        x[COL["related_followed"]] = len(it.related & user.follows)
        x[COL["related_two_hop"]] = len(it.related & two_hop)
        x[COL["followed_reposters"]] = sum(1 for _, who in state.reposts.get(it.key, ()) if who in user.follows)
        x[COL["owner_affinity"]] = math.log1p(sum(user.owner_affinity.get(p, 0) for p in it.related))
        x[COL["already_engaged"]] = float(it.key in user.engaged)
        x[COL["on_engaged_show"]] = float(bool(it.show) and it.show in user.engaged)
        x[COL["item_age_days"]] = (state.as_of - it.created).total_seconds() / DAY_S
        if it.date is not None:
            x[COL["days_until"]] = (it.date - state.as_of).total_seconds() / DAY_S
        x[COL["log_engagement"]] = math.log1p(state.engagement.get(it.key, 0))
        x[COL["log_engagement_7d"]] = math.log1p(state.engagement_recent.get(it.key, 0))
        x[COL["owner_log_followers"]] = math.log1p(max((state.followers.get(p, 0) for p in it.related), default=0))
        x[COL["user_log_activity"]] = math.log1p(user.activity)
        x[COL["user_log_follows"]] = math.log1p(len(user.follows))
        x[COL["explore_score"]] = score_post(explore_candidate(state, user, c, fg), state.as_of)
    return X
