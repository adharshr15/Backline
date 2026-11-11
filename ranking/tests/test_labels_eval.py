import json
import math
import random

import pytest

from backline_rank import metrics
from backline_rank.systems import rrf
from data_gen import hand_label, judge, pool
from tests.test_gen_queries import DOCS

QUERIES = [{"qid": "q0", "query": "mohawk ghost", "intent": "name", "seed": "band:b1", "source": "template",
            "viewer": {"id": "u1", "city": "Houston"}, "split": "test"},
           {"qid": "q1", "query": "bass amp rental", "intent": "gear", "seed": "listing:l1", "source": "llm",
            "viewer": {"id": "u1", "city": "Houston"}, "split": "train"}]


def test_ndcg_mrr_recall_by_hand():
    qrels = {"a": 3, "b": 0, "c": 1}
    run = ["b", "a", "x", "c"]
    dcg = (2**3 - 1) / math.log2(3) + (2**1 - 1) / math.log2(5)
    idcg = (2**3 - 1) / math.log2(2) + (2**1 - 1) / math.log2(3)
    assert metrics.ndcg(run, qrels, 10) == pytest.approx(dcg / idcg)
    assert metrics.mrr(run, qrels, min_rel=2) == 0.5
    assert metrics.recall(run, qrels, 2, min_rel=1) == 0.5
    assert metrics.ndcg(run, {"a": 0}, 10) == 0.0  # no relevant docs: defined as 0, query still counted


def test_metrics_match_ranx_when_installed():
    ranx = pytest.importorskip("ranx")
    qrels = {"q1": {"a": 3, "b": 1, "c": 2}, "q2": {"d": 4, "e": 1}}
    runs = {"q1": ["c", "x", "a", "b"], "q2": ["e", "f", "d"]}
    ours = sum(metrics.ndcg(runs[q], qrels[q], 10) for q in qrels) / 2
    r = ranx.Run({q: {d: 10.0 - i for i, d in enumerate(ds)} for q, ds in runs.items()})
    assert ours == pytest.approx(ranx.evaluate(ranx.Qrels(qrels), r, "ndcg_burges@10"))


def test_rrf_fuses_by_reciprocal_rank():
    fused = rrf([[("a", 9.0), ("b", 1.0)], [("b", 0.9), ("c", 0.1)]], k=60)
    assert [k for k, _ in fused] == ["b", "a", "c"]
    assert fused[0][1] == pytest.approx(1 / 62 + 1 / 61)


def test_pool_unions_systems_keeps_seed_and_merges_incrementally():
    runs = {"s1": {"q0": ["band:b1", "show:s1"], "q1": ["listing:l1"]}, "s2": {"q0": ["venue:v1", "band:b1"], "q1": []}}
    p = pool.build_pool(QUERIES, runs, depth=1, existing={})
    assert p["q0"] == ["band:b1", "venue:v1"]
    assert p["q1"] == ["listing:l1"]
    p2 = pool.build_pool(QUERIES, {"s3": {"q0": ["user:u1"]}}, depth=5, existing=p)
    assert p2["q0"] == ["band:b1", "venue:v1", "user:u1"]


class FakeJudge:
    def __init__(self):
        self.calls = []

    def json(self, system, prompt, schema):
        self.calls.append(prompt)
        cands = json.loads(prompt.split("CANDIDATES:\n", 1)[1])
        return {"items": [{"id": c["id"], "grade": 4 if "Mohawk" in c.get("name", "") else 0} for c in cands]
                + [{"id": "c99", "grade": 3}]}


def test_judge_grades_unjudged_pairs_only_and_shows_names_to_the_judge():
    by_key = {d.key: d for d in DOCS}
    llm = FakeJudge()
    rows = judge.judge_query(llm, QUERIES[0], ["band:b1", "venue:v1"], by_key, "m")
    assert {(r["key"], r["label"]) for r in rows} == {("band:b1", 4), ("venue:v1", 0)}
    assert "Mohawk Ghost" in llm.calls[0] and "Houston" in llm.calls[0]
    todo = judge.pending({"q0": ["band:b1", "venue:v1", "user:u1"]}, [{"qid": "q0", "key": "band:b1", "label": 4}])
    assert todo == {"q0": ["venue:v1", "user:u1"]}


def test_hand_label_sample_is_stratified_and_hides_llm_grades():
    judged = [{"qid": f"q{i}", "key": f"band:b{i}", "label": i % 5} for i in range(100)]
    sample = hand_label.stratified_sample(judged, 20, random.Random(0))
    assert len(sample) == 20 and {s["label"] for s in sample} == {0, 1, 2, 3, 4}
    assert all("label" not in hand_label.public_view(s) for s in sample)


def test_weighted_kappa():
    a = [0, 1, 2, 3, 4, 4, 2]
    assert hand_label.weighted_kappa(a, a) == pytest.approx(1.0)
    assert hand_label.weighted_kappa([0, 0, 4, 4], [4, 4, 0, 0]) < 0


def test_judge_limit_spreads_over_split_and_intent():
    qs = {f"q{i}": {"split": ("train", "test")[i % 2], "intent": ("name", "gear", "typo")[i // 2 % 3]} for i in range(12)}
    first = judge.spread(list(qs), qs)[:6]
    assert {(qs[q]["split"], qs[q]["intent"]) for q in first} == {(s, i) for s in ("train", "test") for i in ("name", "gear", "typo")}
