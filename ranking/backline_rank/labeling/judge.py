"""LLM relevance judgments (0-4) for every pooled (query, doc) pair.

Unlike query generation, the judge sees each candidate's full public profile,
including its name. Labels are appended to data/judgments.jsonl as they arrive, so
the run is resumable and only new pool entries are ever judged.

    python -m backline_rank.labeling.judge                    # Claude Code CLI (claude.ai login)
    python -m backline_rank.labeling.judge --mode api         # Messages API instead
    python -m backline_rank.labeling.judge --limit 30         # 30 pending queries across splits x intents (spot check)
"""
from __future__ import annotations

import argparse
import itertools
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed

from backline_rank.corpus import DATA, SearchDoc, load_corpus, load_jsonl

from .llm import LLM, CliError, items_schema

JUDGMENTS = DATA / "judgments.jsonl"
POOL = DATA / "pool.json"
QUERIES = DATA / "queries.jsonl"
MODEL = "claude-sonnet-5-5"  # judging needs more care than bulk text; see plan
CHUNK = 60
ABOUT_CHARS = 300

SYSTEM = """You grade search results for a local live-music app (bands, venues, shows, people/music workers \
and a gear marketplace). For each candidate, judge how well it satisfies the searcher's query, using this scale:

4 = exactly what they want: the entity they named (typos included), or a perfect match for every stated need
3 = highly relevant: matches the main need and nearly all stated details (genre, place, gear type, craft)
2 = relevant: right kind of thing, but misses or only loosely fits a stated detail (other city, related genre)
1 = marginal: weak or incidental connection
0 = not relevant

Judge from the query's meaning, not word overlap. When the query names no place, results near the searcher \
are somewhat more useful. Grade every candidate id exactly once."""


def candidate_brief(cid: str, d: SearchDoc) -> dict:
    f = d.fields
    b: dict = {"id": cid, "type": d.type, "name": " / ".join(d.names), "place": f"{d.city}, {d.state}"}
    for field in ("genre", "craft", "category"):
        if f.get(field):
            b[field] = f[field]
    for k in ("date", "price", "capacity"):
        if d.meta.get(k) is not None:
            b[k] = d.meta[k]
    about = f.get("bio") or f.get("notes")
    if about:
        b["about"] = about[:ABOUT_CHARS]
    return b


def judge_query(llm, query: dict, keys: list[str], by_key: dict[str, SearchDoc], model: str) -> list[dict]:
    rows = []
    schema = items_schema({"grade": {"type": "integer", "enum": [0, 1, 2, 3, 4]}})
    for i in range(0, len(keys), CHUNK):
        chunk = [k for k in keys[i:i + CHUNK] if k in by_key]
        ids = {f"c{j + 1}": k for j, k in enumerate(chunk)}
        briefs = json.dumps([candidate_brief(cid, by_key[k]) for cid, k in ids.items()], ensure_ascii=False)
        prompt = f"QUERY: {query['query']}\nSEARCHER LOCATION: {query['viewer']['city']}\n\nCANDIDATES:\n{briefs}"
        res = llm.json(SYSTEM, prompt, schema) or {}
        for item in res.get("items", []):
            key = ids.pop(item.get("id"), None)
            if key is not None and item.get("grade") in (0, 1, 2, 3, 4):
                rows.append({"qid": query["qid"], "key": key, "label": item["grade"], "model": model})
    return rows


def pending(pool: dict[str, list[str]], judged: list[dict]) -> dict[str, list[str]]:
    done = {(r["qid"], r["key"]) for r in judged}
    out = {qid: [k for k in keys if (qid, k) not in done] for qid, keys in pool.items()}
    return {qid: keys for qid, keys in out.items() if keys}


def spread(qids: list[str], queries: dict[str, dict]) -> list[str]:
    """Round-robin over (split, intent) so a --limit sample covers every stratum."""
    buckets: dict[tuple, list[str]] = {}
    for qid in qids:
        buckets.setdefault((queries[qid]["split"], queries[qid]["intent"]), []).append(qid)
    lists = list(buckets.values())
    return [q for tier in itertools.zip_longest(*lists) for q in tier if q is not None]


def qrels(judged: list[dict]) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    for r in judged:
        out.setdefault(r["qid"], {})[r["key"]] = r["label"]
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--mode", choices=["cli", "api"], default="cli")
    ap.add_argument("--model", default=MODEL)
    ap.add_argument("--effort", default="medium")
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--limit", type=int, default=None, help="judge at most this many pending queries")
    args = ap.parse_args(argv)
    if not POOL.exists():
        print(f"{POOL} is missing: run `python -m backline_rank.labeling.pool` first.", file=sys.stderr)
        return 1
    queries = {q["qid"]: q for q in load_jsonl(QUERIES)}
    by_key = {d.key: d for d in load_corpus()}
    todo = pending(json.loads(POOL.read_text(encoding="utf8")), load_jsonl(JUDGMENTS) if JUDGMENTS.exists() else [])
    if args.limit:
        todo = {qid: todo[qid] for qid in spread(list(todo), queries)[:args.limit]}
    print(f"{sum(map(len, todo.values()))} pairs to judge across {len(todo)} queries with {args.model}.")
    if not todo:
        return 0
    llm = LLM(args.mode, args.model, args.effort)

    done = 0
    with ThreadPoolExecutor(max_workers=args.workers) as pool, JUDGMENTS.open("a", encoding="utf8") as out:
        futures = {pool.submit(judge_query, llm, queries[qid], keys, by_key, args.model): qid for qid, keys in todo.items()}
        try:
            for fut in as_completed(futures):
                rows = fut.result()
                out.writelines(json.dumps(r) + "\n" for r in rows)
                out.flush()
                done += 1
                print(f"[{done}/{len(todo)}] {futures[fut]}: {len(rows)} labels")
        except (CliError, subprocess.TimeoutExpired) as e:
            for f in futures:
                f.cancel()
            print(f"Stopped after {done} queries: {e}\nRe-run the same command to continue.", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
