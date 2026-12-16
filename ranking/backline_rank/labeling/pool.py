"""Judgment pools: for each query, the union of every system's top-`depth` results plus
the query's seed entity. Pools only grow -- re-running with a new system (e.g. the
legacy Express ranker once the database is up, or a trained LTR model) appends its
unseen results, and judge.py labels only what is new.

    python -m backline_rank.labeling.pool                     # all offline baselines, depth 30
    python -m backline_rank.labeling.pool --runs legacy.json  # add a saved run {qid: [keys]} too
"""
from __future__ import annotations

import argparse
import json
import sys

from backline_rank.corpus import DATA, load_corpus, load_jsonl
from backline_rank.retrieval.embed import EmbeddingIndex
from backline_rank.systems import Systems

POOL = DATA / "pool.json"
QUERIES = DATA / "queries.jsonl"
DEPTH = 30


def build_pool(queries: list[dict], runs: dict[str, dict[str, list[str]]], depth: int,
               existing: dict[str, list[str]]) -> dict[str, list[str]]:
    out = {qid: list(keys) for qid, keys in existing.items()}
    for q in queries:
        keys = out.setdefault(q["qid"], [])
        seen = set(keys)
        for k in [q["seed"], *(k for run in runs.values() for k in run.get(q["qid"], [])[:depth])]:
            if k not in seen:
                seen.add(k)
                keys.append(k)
    return out


def system_runs(queries: list[dict], systems: Systems, depth: int) -> dict[str, dict[str, list[str]]]:
    return {name: {q["qid"]: [k for k, _ in systems.run(name, q["query"], depth)] for q in queries}
            for name in systems.names}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--depth", type=int, default=DEPTH)
    ap.add_argument("--runs", nargs="*", default=[], help="extra saved runs: JSON {qid: [doc keys]}")
    ap.add_argument("--no-embed", action="store_true")
    args = ap.parse_args(argv)
    if not QUERIES.exists():
        print(f"{QUERIES} is missing: run `python -m backline_rank.labeling.gen_queries` first.", file=sys.stderr)
        return 1
    queries = load_jsonl(QUERIES)
    docs = load_corpus()
    systems = Systems(docs, None if args.no_embed else EmbeddingIndex(docs))
    runs = system_runs(queries, systems, args.depth)
    for path in args.runs:
        runs[path] = json.loads(open(path, encoding="utf8").read())
    existing = json.loads(POOL.read_text(encoding="utf8")) if POOL.exists() else {}
    pool = build_pool(queries, runs, args.depth, existing)
    POOL.write_text(json.dumps(pool, indent=0), encoding="utf8")
    before, after = sum(map(len, existing.values())), sum(map(len, pool.values()))
    print(f"Pool: {after} (query, doc) pairs for {len(pool)} queries ({after - before} new).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
