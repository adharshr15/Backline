import random
from collections import Counter
from datetime import datetime, timezone

from backline_rank.corpus import build_docs
from backline_rank.text import fold
from data_gen import gen_queries as gq
from tests.test_search_corpus import CITIES, ENTITIES, GENRES

NOW = datetime(2026, 11, 9, 18, tzinfo=timezone.utc)
EXTRA = [{"kind": "USER", "id": f"u{i}", "name": f"Person {i}", "username": f"person{i}", "city": c, "role": "fan",
          "crafts": [], "bio": ""} for i, c in enumerate(["houston", "austin"] * 5, start=2)]
DOCS = build_docs(ENTITIES + EXTRA, GENRES, CITIES, NOW)


def levenshtein(a, b):  # independent of gq.edit_distance on purpose
    from functools import lru_cache

    @lru_cache(None)
    def d(i, j):
        if i == len(a) or j == len(b):
            return len(a) - i + len(b) - j
        return min(d(i + 1, j) + 1, d(i, j + 1) + 1, d(i + 1, j + 1) + (a[i] != b[j]))
    return d(0, 0)


def test_make_typo_is_a_small_real_edit():
    rng = random.Random(1)
    for name in ["Mohawk Ghost", "Ember Tavern", "Crimsonveil", "Willa Duarte"]:
        for _ in range(20):
            t = gq.make_typo(name, rng)
            assert fold(t) != fold(name) and 1 <= levenshtein(fold(t), fold(name)) <= 2


def test_name_queries_come_from_visible_docs_with_seed_and_intent():
    qs = gq.name_queries(DOCS, 12, random.Random(3), "typo")
    keys = {d.key for d in DOCS}
    assert len(qs) == 12 and all(q["intent"] == "typo" and q["seed"] in keys and q["source"] == "template" for q in qs)


class FakeLLM:
    def __init__(self):
        self.prompts = []

    def json(self, system, prompt, schema):
        self.prompts.append(prompt)
        import json
        briefs = json.loads(prompt.split("\n", 2)[2])
        items = [{"id": b["id"], "query": f"loud dreamy stuff {i}"} for i, b in enumerate(briefs)]
        items.append({"id": "band:nope", "query": "invented id"})
        if briefs:  # one leaked name: must be dropped
            items[0]["query"] = "mohawk ghost style band"
        return {"items": items}


def test_llm_queries_hide_names_from_the_model_and_drop_leaks_and_unknown_ids():
    llm = FakeLLM()
    qs = gq.llm_queries(llm, DOCS, "descriptive", 4, random.Random(0))
    assert all("Mohawk Ghost" not in p and "Ember Tavern" not in p for p in llm.prompts)
    assert not any(q["seed"] in ("band:b1", "show:s1") and "mohawk ghost" in q["query"] for q in qs)
    assert all(q["seed"] != "band:nope" and q["source"] == "llm" for q in qs)


def test_build_assigns_unique_ids_local_viewers_and_stratified_splits():
    counts = {"name": 10, "typo": 10, "genre_location": 5, "gear": 2, "descriptive": 5}
    qs = gq.build_queries(DOCS, FakeLLM(), counts, seed=7)
    assert len({q["qid"] for q in qs}) == len(qs)
    assert len({fold(q["query"]) for q in qs}) == len(qs)
    users = {d.id: d.city for d in DOCS if d.type == "user"}
    assert all(q["viewer"]["id"] in users and q["viewer"]["city"] == users[q["viewer"]["id"]] for q in qs)
    by_intent = Counter((q["intent"], q["split"]) for q in qs)
    assert by_intent[("name", "train")] == 6 and by_intent[("name", "val")] == 2 and by_intent[("name", "test")] == 2
    assert qs == gq.build_queries(DOCS, FakeLLM(), counts, seed=7)  # deterministic given the LLM output


def test_regenerating_queries_retires_labels_that_reference_old_qids(tmp_path):
    for name in ("pool.json", "judgments.jsonl", "hand_sample.json", "hand_labels.jsonl"):
        (tmp_path / name).write_text("x")
    (tmp_path / "queries.jsonl").write_text("old")
    moved = gq.retire_labels(tmp_path)
    assert not any((tmp_path / n).exists() for n in ("pool.json", "judgments.jsonl", "hand_sample.json", "hand_labels.jsonl"))
    assert moved is not None and (moved / "judgments.jsonl").read_text() == "x" and (moved / "queries.jsonl").exists()
    assert gq.retire_labels(tmp_path) is None  # nothing left to retire
