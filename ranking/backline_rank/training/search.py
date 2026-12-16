"""Train and evaluate learned search rankers.

Training rows are every judged (query, doc) pair of the train split. Evaluation reranks
the first-stage candidates (BM25F top 100 + trigram top 50 + MiniLM top 50) of each
val/test query; unjudged candidates count as non-relevant in the metrics.

    python -m backline_rank.training.search                 # tune on val, report on test, write results/ and models/
    python -m backline_rank.training.search --no-embed      # skip MiniLM (faster; drops the semantic group)
    python -m backline_rank.training.search --skip-ablation

Outputs
    results/ltr_test.csv        baselines + lambdamart / pointwise / ranksvm, per intent
    results/ltr_ablation.csv    lambdamart with each feature group removed
    results/ltr_importance.csv  lambdamart gain per feature
    models/search_lambdamart.txt, models/search_model.json
"""
from __future__ import annotations

import argparse
import csv
import itertools
import json
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import numpy as np

from backline_rank import features as F
from backline_rank import ltr, metrics
from backline_rank.corpus import DATA, load_corpus, load_jsonl
from backline_rank.retrieval.candidates import candidates
from backline_rank.retrieval.embed import EmbeddingIndex
from backline_rank.signals import Signals
from backline_rank.systems import Systems
from backline_rank.labeling.judge import JUDGMENTS, QUERIES, qrels as to_qrels
from backline_rank.evaluation import COLUMNS, evaluate

ROOT = Path(__file__).resolve().parents[2]
RESULTS, MODELS = ROOT / "results", ROOT / "models"
GRID = {"num_leaves": [15, 31, 63], "learning_rate": [0.03, 0.1], "min_child_samples": [10, 30]}


@dataclass
class QueryRows:
    qid: str
    keys: list[str]
    X: np.ndarray
    label: np.ndarray  # -1 = unjudged
    is_cand: np.ndarray


def featurize_queries(queries, qrels, systems: Systems, featurizer: F.Featurizer) -> list[QueryRows]:
    index = {d.key: i for i, d in enumerate(systems.docs)}
    out = []
    for n, q in enumerate(queries, 1):
        judged = qrels.get(q["qid"], {})
        cand = [c.doc for c in candidates(q["query"], systems.bm25f, systems.trigram, systems.embed)]
        cand_set = set(cand)
        extra = [index[k] for k in judged if k in index and index[k] not in cand_set]
        idx = cand + extra
        keys = [systems.docs[i].key for i in idx]
        out.append(QueryRows(q["qid"], keys, featurizer.featurize(q["query"], q["viewer"], idx),
                             np.array([judged.get(k, -1) for k in keys]),
                             np.array([i in cand_set for i in idx])))
        if n % 100 == 0:
            print(f"featurized {n}/{len(queries)}", file=sys.stderr)
    return out


def judged_matrix(rows: list[QueryRows], cols: list[int]):
    Xs, ys, groups = [], [], []
    for r in rows:
        m = r.label >= 0
        if m.sum() < 2:
            continue
        Xs.append(r.X[m][:, cols])
        ys.append(r.label[m])
        groups.append(int(m.sum()))
    return np.vstack(Xs), np.concatenate(ys), groups


def rerank(model, rows: list[QueryRows], cols: list[int]) -> dict[str, list[str]]:
    run = {}
    for r in rows:
        m = r.is_cand
        keys = [k for k, c in zip(r.keys, m) if c]
        run[r.qid] = ltr.rank_groups(model.predict(r.X[m][:, cols]), [keys])[0] if keys else []
    return run


def mean_ndcg(run, qrels, rows) -> float:
    return float(np.mean([metrics.ndcg(run[r.qid], qrels.get(r.qid, {}), 10) for r in rows]))


def write_csv(path: Path, rows: list[dict], columns: list[str]) -> None:
    with path.open("w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, columns)
        w.writeheader()
        w.writerows({k: (round(v, 4) if isinstance(v, float) else v) for k, v in r.items()} for r in rows)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--no-embed", action="store_true")
    ap.add_argument("--skip-ablation", action="store_true")
    args = ap.parse_args(argv)
    if not JUDGMENTS.exists():
        print(f"{JUDGMENTS} is missing: run pool.py and judge.py first.", file=sys.stderr)
        return 1

    manifest = json.loads((DATA / "manifest.json").read_text(encoding="utf8"))
    now = datetime.fromisoformat(manifest["now"].replace("Z", "+00:00"))
    docs = load_corpus()
    systems = Systems(docs, None if args.no_embed else EmbeddingIndex(docs))
    signals = Signals(load_jsonl(DATA / "interactions.jsonl"), now)
    cities = json.loads((DATA / "cities.json").read_text(encoding="utf8"))
    featurizer = F.Featurizer(docs, systems.bm25f, systems.trigram, systems.embed, signals, cities, now)

    qrels = to_qrels(load_jsonl(JUDGMENTS))
    queries = [q for q in load_jsonl(QUERIES) if q["qid"] in qrels]
    split = {s: [q for q in queries if q["split"] == s] for s in ("train", "val", "test")}
    print({s: len(v) for s, v in split.items()}, "judged queries per split", file=sys.stderr)
    if not split["train"] or not split["val"] or not split["test"]:
        print("Need judged queries in train, val and test.", file=sys.stderr)
        return 1
    rows = {s: featurize_queries(v, qrels, systems, featurizer) for s, v in split.items()}

    drop = {"semantic"} if args.no_embed else set()
    names = F.columns(drop)
    cols = [F.FEATURES.index(f) for f in names]
    X, y, g = judged_matrix(rows["train"], cols)
    Xv, yv, gv = judged_matrix(rows["val"], cols)

    # Tune LambdaMART on val NDCG@10 of the reranked candidates.
    best, best_params, best_model = -1.0, {}, None
    for values in itertools.product(*GRID.values()):
        params = dict(zip(GRID, values))
        model = ltr.train("lambdamart", X, y, g, Xv, yv, gv, **params)
        score = mean_ndcg(rerank(model, rows["val"], cols), qrels, rows["val"])
        print(f"lambdamart {params}: val ndcg@10={score:.4f}", file=sys.stderr)
        if score > best:
            best, best_params, best_model = score, params, model

    learned = {"lambdamart": best_model,
               "pointwise": ltr.train("pointwise", X, y, g, Xv, yv, gv),
               "ranksvm": ltr.train("ranksvm", X, y, g)}
    test_q = split["test"]
    runs = {name: {q["qid"]: [k for k, _ in systems.run(name, q["query"])] for q in test_q} for name in systems.names}
    runs |= {name: rerank(m, rows["test"], cols) for name, m in learned.items()}
    results = evaluate(runs, test_q, qrels)

    RESULTS.mkdir(exist_ok=True)
    MODELS.mkdir(exist_ok=True)
    write_csv(RESULTS / "ltr_test.csv", results, COLUMNS)
    best_model.booster_.save_model(str(MODELS / "search_lambdamart.txt"))
    (MODELS / "search_model.json").write_text(json.dumps({"features": names, "params": best_params,
                                                          "val_ndcg@10": best}, indent=2))
    gain = best_model.booster_.feature_importance("gain")
    write_csv(RESULTS / "ltr_importance.csv",
              sorted(({"feature": f, "gain": float(v)} for f, v in zip(names, gain)), key=lambda r: -r["gain"]),
              ["feature", "gain"])

    if not args.skip_ablation:
        abl = []
        for group in ["none", *(gname for gname in F.GROUPS if gname not in drop)]:
            names_g = F.columns(drop | ({group} if group != "none" else set()))
            cols_g = [F.FEATURES.index(f) for f in names_g]
            Xg, yg, gg = judged_matrix(rows["train"], cols_g)
            Xvg, yvg, gvg = judged_matrix(rows["val"], cols_g)
            m = ltr.train("lambdamart", Xg, yg, gg, Xvg, yvg, gvg, **best_params)
            r = evaluate({f"-{group}": rerank(m, rows["test"], cols_g)}, test_q, qrels)
            abl += [x | {"system": f"lambdamart -{group}" if group != "none" else "lambdamart"} for x in r]
        write_csv(RESULTS / "ltr_ablation.csv", abl, COLUMNS)

    print(f"\nbest lambdamart params {best_params} (val ndcg@10 {best:.3f})")
    print(f"{'system':<16}{'n':>5}{'ndcg@10':>9}{'mrr':>7}{'R@50':>7}")
    for r in results:
        if r["intent"] == "all":
            print(f"{r['system']:<16}{r['n']:>5}{r['ndcg@10']:>9.3f}{r['mrr']:>7.3f}{r['recall@50']:>7.3f}")
    print(f"\nWrote {RESULTS}/ltr_*.csv and {MODELS}/search_lambdamart.txt")
    return 0


if __name__ == "__main__":
    sys.exit(main())
