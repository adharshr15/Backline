import numpy as np
import pytest

from backline_rank import features as F
from backline_rank import ltr, metrics
from backline_rank.retrieval.bm25f import BM25F
from backline_rank.retrieval.trigram import TrigramIndex
from backline_rank.signals import Signals
from tests.test_gen_queries import DOCS
from tests.test_search_corpus import CITIES, FakeEncoder
from backline_rank.retrieval.embed import EmbeddingIndex


def ev(t, actor, action, target):
    a_type, a_id = actor.split(":")
    t_type, t_id = target.split(":")
    return {"t": t, "actor": {"type": a_type.upper(), "id": a_id}, "action": action,
            "target": {"type": t_type.upper(), "id": t_id}}


EVENTS = [
    ev("2026-01-01T00:00:00Z", "user:u2", "FOLLOW", "band:b1"),
    ev("2026-01-02T00:00:00Z", "user:u3", "FOLLOW", "band:b1"),
    ev("2026-01-03T00:00:00Z", "user:u1", "FOLLOW", "user:u2"),
    ev("2026-01-04T00:00:00Z", "user:u4", "FOLLOW", "venue:v1"),
    ev("2026-01-05T00:00:00Z", "user:u2", "RSVP", "show:s1"),
    ev("2026-01-06T00:00:00Z", "user:u4", "SAVE", "listing:l1"),
    ev("2026-12-01T00:00:00Z", "user:u5", "FOLLOW", "band:b2"),  # after as_of: ignored
]
AS_OF = "2026-11-09T18:00:00Z"


@pytest.fixture(scope="module")
def signals():
    return Signals(EVENTS, AS_OF)


@pytest.fixture(scope="module")
def featurizer(signals):
    return F.Featurizer(DOCS, BM25F(DOCS), TrigramIndex(DOCS), EmbeddingIndex(DOCS, FakeEncoder(), cache_dir=None),
                        signals, CITIES)


def test_signals_count_as_of_and_follow_hops(signals):
    assert signals.followers["band:b1"] == 2 and signals.followers.get("band:b2", 0) == 0
    assert signals.engagement["show:s1"] == 1 and signals.engagement["listing:l1"] == 1
    by = {d.key: d for d in DOCS}
    assert signals.hops("u2", by["band:b1"]) == 1
    assert signals.hops("u2", by["show:s1"]) == 1  # follows a lineup band
    assert signals.hops("u1", by["band:b1"]) == 2  # follows u2, who follows b1
    assert signals.hops("u4", by["band:b1"]) == 0 and signals.hops("u4", by["show:s1"]) == 1  # via venue


def test_feature_vector_layout_and_values(featurizer):
    keys = [d.key for d in DOCS]
    idx = [keys.index("band:b1"), keys.index("listing:l1")]
    viewer = {"id": "u2", "city": "Houston"}
    X = featurizer.featurize("Mohawk Ghost", viewer, idx)
    assert X.shape == (2, len(F.FEATURES))
    row = dict(zip(F.FEATURES, X[0]))
    assert row["exact_name"] == 1 and row["name_prefix"] == 1 and row["is_band"] == 1
    assert row["same_city"] == 1 and row["distance_km"] == pytest.approx(0, abs=1)
    assert row["log_followers"] == pytest.approx(np.log1p(2)) and row["follow_hops"] == 1
    assert row["bm25f"] > 0 and row["trgm_sim"] == pytest.approx(1.0)
    other = dict(zip(F.FEATURES, X[1]))
    assert other["exact_name"] == 0 and other["same_city"] == 0 and other["distance_km"] > 200


def test_query_city_and_kind_words(featurizer):
    keys = [d.key for d in DOCS]
    idx = [keys.index("band:b1"), keys.index("band:b2"), keys.index("venue:v1")]
    X = featurizer.featurize("shoegaze bands houston", {"id": "u1", "city": "Austin"}, idx)
    rows = [dict(zip(F.FEATURES, x)) for x in X]
    assert rows[0]["query_city_match"] == 1 and rows[1]["query_city_mismatch"] == 1
    assert rows[0]["query_kind_match"] == 1 and rows[2]["query_kind_match"] == -1


def test_drop_groups_removes_exactly_their_columns():
    cols = F.columns(drop={"social", "semantic"})
    assert "follow_hops" not in cols and "embed_cos" not in cols and "bm25f" in cols
    assert len(cols) == len(F.FEATURES) - len(F.GROUPS["social"]) - len(F.GROUPS["semantic"])


def synthetic(n_q=40, n_d=12, seed=0):
    """Label = round(4 * sigmoid-ish of feature 0); feature 1 is noise."""
    rng = np.random.default_rng(seed)
    X = rng.normal(size=(n_q * n_d, 2))
    y = np.clip(np.round(X[:, 0] + 2), 0, 4).astype(int)
    return X, y, [n_d] * n_q


def test_models_learn_a_planted_signal():
    X, y, g = synthetic()
    Xv, yv, gv = synthetic(seed=1)
    for name in ("lambdamart", "pointwise", "ranksvm"):
        model = ltr.train(name, X, y, g, Xv, yv, gv)
        keys = [[str(i) for i in range(start, start + g)] for start, g in zip(np.cumsum([0] + gv[:-1]), gv)]
        ranked = ltr.rank_groups(model.predict(Xv), keys)
        ndcg = np.mean([metrics.ndcg(r, {k: int(yv[int(k)]) for k in ks}, 10) for r, ks in zip(ranked, keys)])
        assert ndcg > 0.95, (name, ndcg)


def test_pairwise_differences_only_within_query_and_label_differs():
    X = np.array([[1.0], [0.0], [5.0], [5.0]])
    y = np.array([2, 0, 1, 1])
    D, s = ltr.pairwise(X, y, [2, 2])
    assert D.shape == (2, 1) and set(s) == {1, -1}  # one pair, both orientations; tied query skipped


def test_rank_groups_orders_each_query_by_score():
    keys = [["a", "b", "c"], ["d", "e"]]
    out = ltr.rank_groups(np.array([0.1, 0.9, 0.5, 2.0, 3.0]), keys)
    assert out == [["b", "c", "a"], ["e", "d"]]
