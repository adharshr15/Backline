"""Search metrics for every baseline (and any saved run) against the judged pool.

    python -m backline_rank.evaluation                      # test split
    python -m backline_rank.evaluation --split all --runs legacy.json

Writes results/search_<split>.csv (one row per system x intent, plus "all").
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path
from statistics import mean

from backline_rank import metrics
from backline_rank.corpus import load_corpus, load_jsonl
from backline_rank.retrieval.embed import EmbeddingIndex
from backline_rank.systems import Systems
from backline_rank.labeling.judge import JUDGMENTS, QUERIES, qrels as to_qrels

RESULTS = Path(__file__).resolve().parents[1] / "results"
COLUMNS = ["system", "intent", "n", "ndcg@10", "mrr", "recall@50", "judged@10"]


def evaluate(runs: dict[str, dict[str, list[str]]], queries: list[dict], qrels: dict[str, dict[str, int]]) -> list[dict]:
    rows = []
    for system, run in runs.items():
        groups: dict[str, list[dict]] = {"all": queries}
        for q in queries:
            groups.setdefault(q["intent"], []).append(q)
        for intent, qs in groups.items():
            qs = [q for q in qs if q["qid"] in qrels]
            if not qs:
                continue
            per = lambda f: mean(f(run.get(q["qid"], []), qrels[q["qid"]]) for q in qs)
            rows.append({"system": system, "intent": intent, "n": len(qs),
                         "ndcg@10": per(lambda r, j: metrics.ndcg(r, j, 10)),
                         "mrr": per(lambda r, j: metrics.mrr(r, j)),
                         "recall@50": per(lambda r, j: metrics.recall(r, j, 50)),
                         "judged@10": per(lambda r, j: metrics.judged_at(r, j, 10))})
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--split", default="test", choices=["train", "val", "test", "all"])
    ap.add_argument("--runs", nargs="*", default=[], help="saved runs: JSON {qid: [doc keys]}")
    ap.add_argument("--no-embed", action="store_true")
    args = ap.parse_args(argv)
    if not JUDGMENTS.exists():
        print(f"{JUDGMENTS} is missing: run pool.py and judge.py first.", file=sys.stderr)
        return 1
    queries = [q for q in load_jsonl(QUERIES) if args.split == "all" or q["split"] == args.split]
    qrels = to_qrels(load_jsonl(JUDGMENTS))
    docs = load_corpus()
    systems = Systems(docs, None if args.no_embed else EmbeddingIndex(docs))
    runs = {name: {q["qid"]: [k for k, _ in systems.run(name, q["query"])] for q in queries} for name in systems.names}
    for path in args.runs:
        runs[Path(path).stem] = json.loads(Path(path).read_text(encoding="utf8"))
    rows = evaluate(runs, queries, qrels)

    RESULTS.mkdir(exist_ok=True)
    out = RESULTS / f"search_{args.split}.csv"
    with out.open("w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, COLUMNS)
        w.writeheader()
        w.writerows({k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()} for r in rows)
    print(f"{'system':<16}{'intent':<16}{'n':>5}{'ndcg@10':>9}{'mrr':>7}{'R@50':>7}{'judged':>8}")
    for r in rows:
        print(f"{r['system']:<16}{r['intent']:<16}{r['n']:>5}{r['ndcg@10']:>9.3f}{r['mrr']:>7.3f}"
              f"{r['recall@50']:>7.3f}{r['judged@10']:>8.2f}")
    print(f"\nWrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
