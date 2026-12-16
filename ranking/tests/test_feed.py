from datetime import datetime, timedelta, timezone

import numpy as np
import pytest

from backline_rank.feed import explore as ex
from backline_rank.feed import metrics as fm
from backline_rank.feed.candidates import CandidateIndex
from backline_rank.feed.features import COL, FEATURES, featurize
from backline_rank.feed.world import World, genre_sim

# --- parity with backend/tests/unit/postRanking.unit.test.ts -----------------------------
NOW = datetime(2026, 9, 11, 12, tzinfo=timezone.utc)
days_ago = lambda d: NOW - timedelta(days=d)
_seq = [0]


def cand(id=None, owner=None, created=NOW, likes=0, comments=0, **signals):
    _seq[0] += 1
    return ex.PostCandidate(id or f"p{_seq[0]:04d}", owner or f"BAND:{_seq[0]}", created, likes, comments, signals)


def test_score_weights_signals_decay_and_engagement_like_ts():
    assert ex.score_post(cand(local=True), NOW) - ex.score_post(cand(followedOwner=True), NOW) == pytest.approx(1)
    assert ex.score_post(cand(local=True, genreMatch=True), NOW) == pytest.approx(4)
    assert ex.score_post(cand(), NOW) - ex.score_post(cand(created=days_ago(14)), NOW) == pytest.approx(1)
    assert ex.score_post(cand(created=NOW + timedelta(days=1)), NOW) == ex.score_post(cand(), NOW)
    assert ex.score_post(cand(comments=1), NOW) == pytest.approx(ex.score_post(cand(likes=2), NOW))


def test_rank_orders_ties_merges_caps_and_trims_like_ts():
    ranked = ex.rank_posts([cand("stale", created=days_ago(30)), cand("global"), cand("local", local=True)], NOW)
    assert [p.id for p in ranked] == ["local", "global", "stale"]
    a, b, c = cand("b-post"), cand("a-post"), cand("c-post")
    assert [p.id for p in ex.rank_posts([a, b, c], NOW)] == ["a-post", "b-post", "c-post"]
    shared = [cand("shared", local=True), cand("shared", followedOwner=True), cand("other", local=True),
              cand("stale", created=days_ago(30))]
    out = ex.rank_posts(shared, NOW)
    assert out[0].id == "shared" and out[0].signals["local"] and out[0].signals["followedOwner"]
    hot = [cand(f"hot{i}", "BAND:hot", local=True) for i in range(10)]
    cold = [cand(f"cold{i}", f"USER:{i}") for i in range(8)]
    out = ex.rank_posts(hot + cold, NOW)
    assert sum(p.owner_key == "BAND:hot" for p in out[:9]) == 2
    assert sorted(p.id for p in out) == sorted(p.id for p in hot + cold)
    assert len(ex.rank_posts([cand(f"solo{i}", "BAND:solo") for i in range(9)], NOW)) == 9
    assert len(ex.rank_posts([cand() for _ in range(7)], NOW)) == 6
    assert len(ex.rank_posts([cand() for _ in range(ex.MAX_RANKED + 50)], NOW)) == ex.MAX_RANKED


def test_merge_feed_puts_a_show_once_at_its_latest_activity():
    t = lambda h: NOW + timedelta(hours=h)
    out = ex.merge_feed([("post:p", t(2))], [("show:a", t(1)), ("show:b", t(5))],
                        [("show:a", "band:x", t(3)), ("show:a", "band:y", t(4)), ("show:b", "band:x", t(0))])
    assert out == [("show:b", t(5)), ("show:a", t(4)), ("post:p", t(2))]


# --- world, candidates, features ---------------------------------------------------------
T0 = datetime(2026, 11, 1, tzinfo=timezone.utc)
iso = lambda d: (T0 + timedelta(days=d)).isoformat().replace("+00:00", "Z")
CITIES = [{"key": "houston", "name": "Houston", "state": "TX", "lat": 29.76, "lng": -95.37},
          {"key": "austin", "name": "Austin", "state": "TX", "lat": 30.27, "lng": -97.74}]
ENTITIES = [
    {"kind": "USER", "id": "u1", "city": "houston"}, {"kind": "USER", "id": "u2", "city": "austin"},
    {"kind": "BAND", "id": "b1", "city": "houston", "genres": ["shoegaze"]},
    {"kind": "BAND", "id": "b2", "city": "austin", "genres": ["rap"]},
    {"kind": "VENUE", "id": "v1", "city": "houston"},
    {"kind": "SHOW", "id": "s1", "city": "houston", "date": iso(5), "status": "CONFIRMED", "createdAt": iso(-10),
     "createdBy": {"type": "VENUE", "id": "v1"}, "lineup": [{"id": "b1"}], "venue": {"id": "v1"}},
    {"kind": "SHOW", "id": "s2", "city": "austin", "date": iso(10), "status": "CONFIRMED", "createdAt": iso(-3),
     "createdBy": {"type": "BAND", "id": "b2"}, "lineup": [{"id": "b2"}], "venue": {}},
    {"kind": "SHOW", "id": "s_played", "city": "houston", "date": iso(-1), "status": "CONFIRMED",
     "createdAt": iso(-20), "createdBy": {"type": "BAND", "id": "b1"}, "lineup": [{"id": "b1"}], "venue": {}},
    {"kind": "POST", "id": "p1", "owner": {"type": "BAND", "id": "b1"}, "city": "houston", "createdAt": iso(-1)},
    {"kind": "POST", "id": "p2", "owner": {"type": "BAND", "id": "b2"}, "city": "austin", "createdAt": iso(-2),
     "showId": "s2"},
    {"kind": "POST", "id": "p_old", "owner": {"type": "BAND", "id": "b1"}, "city": "houston", "createdAt": iso(-40)},
    {"kind": "POST", "id": "p_new", "owner": {"type": "BAND", "id": "b1"}, "city": "houston", "createdAt": iso(1)},
]


def ev(d, actor, action, target):
    (at, ai), (tt, ti) = actor.split(":"), target.split(":")
    return {"t": iso(d), "actor": {"type": at.upper(), "id": ai}, "action": action,
            "target": {"type": tt.upper(), "id": ti}}


EVENTS = [
    ev(-30, "user:u1", "FOLLOW", "band:b1"), ev(-30, "user:u1", "SCENE_FOLLOW", "scene:houston"),
    ev(-25, "user:u2", "FOLLOW", "band:b2"), ev(-20, "user:u2", "FOLLOW", "user:u1"),
    ev(-2, "venue:v1", "REPOST", "show:s2"), ev(-1, "user:u1", "REPOST", "show:s2"),
    ev(-1, "user:u2", "LIKE", "post:p2"), ev(-0.5, "user:u2", "COMMENT", "post:p2"),
    ev(1, "user:u1", "RSVP", "show:s1"), ev(2, "user:u1", "LIKE", "post:p2"),
    ev(2, "user:u2", "LIKE", "post:p_new"),  # item did not exist at as_of: not a label
]


@pytest.fixture(scope="module")
def world():
    return World(ENTITIES, EVENTS, CITIES)


def test_live_items_and_labels_respect_as_of(world):
    assert {i.key for i in world.live(T0)} == {"show:s1", "show:s2", "post:p1", "post:p2"}
    assert world.labels(T0, timedelta(days=14)) == {"user:u1": {"show:s1", "post:p2"}}
    assert world.items["post:p2"].genres == {"rap"} and world.profile_genres["venue:v1"] == {"shoegaze"}


def test_state_reconstructs_follows_engagement_and_user_view(world):
    st = world.state(T0)
    assert st.follows["user:u1"] == {"band:b1"} and st.followers["band:b1"] == 1
    assert st.engagement["post:p2"] == 2 and st.comments["post:p2"] == 1 and len(st.reposts["show:s2"]) == 2
    u2 = st.user("user:u2")
    assert u2.scenes == {"austin"} and "post:p2" in u2.engaged and genre_sim(u2, world.items["show:s2"]) > 0
    cold = st.user("user:u2", cold=True)
    assert not cold.follows and not cold.genres and cold.scenes == {"austin"}
    assert world.state(T0 - timedelta(days=26)).follows.get("user:u2", set()) == set()


def test_network_pool_mirrors_home_feed(world):
    st = world.state(T0)
    idx = CandidateIndex(st)
    u1 = {k: (t, n) for k, t, n in idx.network(st.user("user:u1"))}
    assert set(u1) == {"post:p1", "show:s1"}  # followed band + Houston scene; own repost of s2 does not count
    u2 = {k: (t, n) for k, t, n in idx.network(st.user("user:u2"))}
    # u2 follows u1, whose repost bumps s2 to the repost time.
    assert u2["show:s2"] == (T0 - timedelta(days=1), 1) and "post:p2" in u2


def test_features_have_fixed_layout(world):
    st = world.state(T0)
    idx = CandidateIndex(st)
    user = st.user("user:u1")
    cands = idx.candidates(user, None)
    X = featurize(st, user, cands, None)
    assert X.shape == (len(cands), len(FEATURES))
    row = {c.item.key: X[i] for i, c in enumerate(cands)}
    assert row["show:s1"][COL["src_network"]] == 1 and row["show:s1"][COL["related_followed"]] == 1
    assert row["show:s1"][COL["days_until"]] == pytest.approx(5)
    assert np.isnan(row["show:s1"][COL["als_score"]])


def test_feed_metrics():
    assert fm.recall(["a", "b", "c"], {"b", "z"}, 2) == 0.5
    assert fm.coverage([["a", "b"], ["a", "c"]], 2, catalog=10) == pytest.approx(0.3)
    genres = {"a": {"rock"}, "b": {"rock"}, "c": {"rap"}}
    assert fm.intra_list_diversity(["a", "b"], genres) == 0.0
    assert fm.intra_list_diversity(["a", "c"], genres) == 1.0
    assert fm.owner_diversity(["a", "b", "c"], {"a": "x", "b": "x", "c": "y"}, 3) == pytest.approx(2 / 3)


def test_als_scores_known_users_and_skips_followed_profiles(world):
    from backline_rank.feed.candidates import ALS
    st = world.state(T0)
    als = ALS(st, factors=4, iterations=3)
    assert np.isfinite(als.score("user:u1", {"band:b1"}))
    assert np.isnan(als.score("user:nobody", {"band:b1"}))
    assert "band:b1" not in als.top_profiles("user:u1", 5, exclude={"band:b1"})
