"""Report builder: tables and figures from results/*.csv."""
import csv

from eval.report import build, md_table


def write_csv(path, rows):
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


def search_rows(system, ndcg):
    return [{"system": system, "intent": i, "n": 10, "ndcg@10": ndcg, "mrr": ndcg, "recall@50": ndcg, "judged@10": 1}
            for i in ["all", "name", "typo", "genre_location", "gear", "descriptive"]]


def feed_rows(system, ndcg):
    return [{"system": system, "subset": s, "users": 5, "ndcg@10": ndcg, "recall@20": ndcg,
             "coverage@10": 0.3, "ild@10": 0.9, "owners@10": 0.9} for s in ["all", "light", "cold"]]


def test_md_table_formats_floats():
    out = md_table(["a", "b"], [["x", 0.12345], ["y", 2]])
    assert out.splitlines() == ["| a | b |", "|---|---|", "| x | 0.123 |", "| y | 2 |"]


def test_build_writes_tables_and_figures(tmp_path):
    res = tmp_path / "results"
    res.mkdir()
    write_csv(res / "search_test.csv", search_rows("run_legacy", 0.1) + search_rows("bm25f", 0.5))
    write_csv(res / "ltr_test.csv", search_rows("bm25f", 0.5) + search_rows("lambdamart", 0.8))
    write_csv(res / "ltr_ablation.csv", search_rows("lambdamart", 0.8) + search_rows("lambdamart -lexical", 0.6))
    write_csv(res / "feed_test.csv", feed_rows("chronological", 0.08) + feed_rows("explore", 0.13)
              + feed_rows("lgbm_binary+diversity", 0.26))
    robust = []
    for v in ["default", "noise12"]:
        for r in feed_rows("explore", 0.1) + feed_rows("lgbm_binary+diversity", 0.2):
            if r["subset"] == "all":
                robust.append({"variant": v, **r})
    write_csv(res / "feed_robustness.csv", robust)
    write_csv(res / "latency.csv", [
        {"endpoint": "search", "ranker": "learned", "n": 3, "errors": 0, "fallbacks": 0,
         "mean_ms": 70, "p50_ms": 70, "p95_ms": 80, "p99_ms": 90, "max_ms": 95},
        {"endpoint": "search", "ranker": "legacy", "n": 3, "errors": 0, "fallbacks": 0,
         "mean_ms": 30, "p50_ms": 30, "p95_ms": 40, "p99_ms": 45, "max_ms": 50},
    ])
    out = tmp_path / "report"
    build(res, out, agreement=[(0, 0), (2, 3), (4, 4), (1, 1)])

    tables = (out / "tables.md").read_text(encoding="utf-8")
    assert "LambdaMART" in tables and "0.800" in tables
    assert "Legacy" in tables and "lexical" in tables
    assert "kappa" in tables.lower()
    for name in ["search_systems", "search_intents", "search_ablation", "feed_systems",
                 "feed_robustness", "latency"]:
        assert (out / f"fig_{name}.png").stat().st_size > 1000, name


def test_build_skips_missing_inputs(tmp_path):
    res = tmp_path / "results"
    res.mkdir()
    out = tmp_path / "report"
    build(res, out, agreement=[])
    assert (out / "tables.md").exists()
    assert not list(out.glob("*.png"))
