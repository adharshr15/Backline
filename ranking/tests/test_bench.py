"""Latency bench helpers: percentiles, summaries and request scheduling."""
import pytest

from bench.latency import Sample, percentile, schedule, summarize


def test_percentile_nearest_rank():
    xs = list(range(1, 101))  # 1..100
    assert percentile(xs, 50) == 50
    assert percentile(xs, 95) == 95
    assert percentile(xs, 100) == 100
    assert percentile([7.0], 95) == 7.0
    assert percentile([3, 1, 2], 50) == 2  # order does not matter


def test_percentile_rejects_empty():
    with pytest.raises(ValueError):
        percentile([], 95)


def test_summarize_groups_and_counts_fallbacks_and_errors():
    samples = [
        Sample("search", "learned", 10.0, 200, "learned"),
        Sample("search", "learned", 30.0, 200, "legacy"),  # fell back
        Sample("search", "learned", 20.0, 200, "learned"),
        Sample("search", "learned", 999.0, 500, None),     # error: excluded from timings
        Sample("search", "legacy", 5.0, 200, "legacy"),
    ]
    rows = {(r["endpoint"], r["ranker"]): r for r in summarize(samples)}
    learned = rows[("search", "learned")]
    assert learned["n"] == 3
    assert learned["errors"] == 1
    assert learned["fallbacks"] == 1
    assert learned["p50_ms"] == 20.0
    assert learned["max_ms"] == 30.0
    assert rows[("search", "legacy")]["fallbacks"] == 0


def test_schedule_interleaves_rankers_and_rotates_tokens():
    plan = schedule(["a", "b", "c"], ["learned", "legacy"], ["t1", "t2"])
    # every item is requested once per ranker, alternating, so drift hits both equally
    assert [(item, r) for item, r, _ in plan] == [
        ("a", "learned"), ("a", "legacy"), ("b", "learned"),
        ("b", "legacy"), ("c", "learned"), ("c", "legacy"),
    ]
    assert [t for _, _, t in plan] == ["t1", "t2", "t1", "t2", "t1", "t2"]
