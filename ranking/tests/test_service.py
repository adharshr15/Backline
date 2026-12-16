from datetime import timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backline_rank import features as F
from backline_rank.feed.features import COL as FCOL, FEATURES as FEED_FEATURES
from backline_rank.feed.world import World
from backline_rank.serving import FeedRanker, SearchRanker
from backline_rank.signals import Signals
from backline_rank.systems import Systems
from backline_rank.api.app import create_app
from tests import test_feed as tf
from tests.test_gen_queries import DOCS
from tests.test_search_corpus import CITIES


class ColumnModel:
    """Stands in for a booster: scores by one feature column."""

    def __init__(self, col):
        self.col = col

    def predict(self, X):
        return np.nan_to_num(X[:, self.col], nan=0.0)


@pytest.fixture(scope="module")
def client():
    systems = Systems(DOCS)
    featurizer = F.Featurizer(DOCS, systems.bm25f, systems.trigram, None, Signals([], "2026-11-09T18:00:00Z"), CITIES)
    search = SearchRanker(systems, featurizer, ColumnModel(0), F.columns({"semantic"}))
    world = World(tf.ENTITIES, tf.EVENTS, tf.CITIES)
    world.now = tf.T0
    feed = FeedRanker(world, ColumnModel(FCOL["genre_sim"]), FEED_FEATURES)
    return TestClient(create_app(search, feed, {"search_model": "test", "feed_model": "test"}))


def test_health(client):
    assert client.get("/health").json()["ok"] is True


def test_search_returns_typed_ids_paged_and_filtered(client):
    r = client.post("/search", json={"q": "mohawk ghost", "viewer": {"type": "user", "id": "u1"}, "limit": 1}).json()
    assert r["results"] == [{"type": "band", "id": "b1", "score": r["results"][0]["score"]}] and r["total"] >= 2
    shows = client.post("/search", json={"q": "mohawk ghost", "types": ["show"]}).json()["results"]
    assert [x["id"] for x in shows] == ["s1"]
    assert client.post("/search", json={"q": "mohawk ghost", "city": "Austin"}).json()["results"] == []
    assert client.post("/search", json={"q": "  "}).json() == {"results": [], "total": 0, "counts": {}, "model": "test"}
    assert client.post("/search", json={"q": "mohawk ghost"}).json()["counts"] == {"band": 1, "show": 1}


def test_search_validates_input(client):
    assert client.post("/search", json={"q": "x" * 201}).status_code == 422
    assert client.post("/search", json={"q": "a", "types": ["scene"]}).status_code == 422
    assert client.post("/search", json={"q": "a", "limit": 1000}).status_code == 422
    assert client.post("/search", json={"q": "a", "viewer": {"type": "admin", "id": "x"}}).status_code == 422


def test_feed_reorders_pool_keeps_unknown_items_and_expands(client):
    r = client.post("/feed", json={"viewer": {"type": "user", "id": "u2"}, "pool": ["post:p1", "show:s2", "post:zzz"],
                                   "expand": False}).json()["results"]
    keys = [f"{x['type']}:{x['id']}" for x in r]
    assert set(keys) == {"post:p1", "show:s2", "post:zzz"}
    assert keys[0] == "show:s2"  # u2's history is rap; s2 is the rap show
    assert keys[-1] == "post:zzz" and r[-1]["score"] is None
    expanded = client.post("/feed", json={"viewer": {"type": "user", "id": "u2"}, "pool": []}).json()["results"]
    assert {f"{x['type']}:{x['id']}" for x in expanded} >= {"show:s2", "post:p2"}


def test_feed_passes_unknown_viewers_through_and_rejects_bad_keys(client):
    r = client.post("/feed", json={"viewer": {"type": "band", "id": "b1"}, "pool": ["post:p1", "show:s1"]}).json()
    assert [x["id"] for x in r["results"]] == ["p1", "s1"]
    assert client.post("/feed", json={"viewer": {"type": "user", "id": "u1"}, "pool": ["user:u2"]}).status_code == 422
