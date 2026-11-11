"""Hand labels for checking the LLM judge (weighted Cohen's kappa).

Draws a sample of judged pairs stratified by the LLM's grade, shows them to you one
at a time without the LLM's grade, and saves your 0-4 label. Resumable.

    python -m data_gen.hand_label             # label (150 pairs by default)
    python -m data_gen.hand_label --kappa     # agreement report
"""
from __future__ import annotations

import argparse
import json
import random
import sys

import numpy as np

from backline_rank.corpus import DATA, load_corpus, load_jsonl

from .judge import JUDGMENTS, QUERIES, SYSTEM, candidate_brief

HAND = DATA / "hand_labels.jsonl"
SAMPLE = DATA / "hand_sample.json"
GRADES = (0, 1, 2, 3, 4)


def stratified_sample(judged: list[dict], n: int, rng: random.Random) -> list[dict]:
    by_grade = {g: [r for r in judged if r["label"] == g] for g in GRADES}
    for rows in by_grade.values():
        rng.shuffle(rows)
    out: list[dict] = []
    while len(out) < n and any(by_grade.values()):
        for g in GRADES:
            if by_grade[g] and len(out) < n:
                out.append(by_grade[g].pop())
    rng.shuffle(out)
    return out


def public_view(row: dict) -> dict:
    return {"qid": row["qid"], "key": row["key"]}


def weighted_kappa(a: list[int], b: list[int], weights: str = "quadratic") -> float:
    k = len(GRADES)
    obs = np.zeros((k, k))
    for x, y in zip(a, b):
        obs[x, y] += 1
    obs /= obs.sum()
    exp = np.outer(obs.sum(axis=1), obs.sum(axis=0))
    i, j = np.indices((k, k))
    w = (i - j) ** 2 if weights == "quadratic" else np.abs(i - j)
    denom = (w * exp).sum()
    return 1.0 if denom == 0 else 1 - (w * obs).sum() / denom


def report() -> int:
    llm = {(r["qid"], r["key"]): r["label"] for r in load_jsonl(JUDGMENTS)}
    pairs = [(llm[(h["qid"], h["key"])], h["label"]) for h in load_jsonl(HAND) if (h["qid"], h["key"]) in llm]
    if not pairs:
        print("No hand labels yet.")
        return 1
    a, b = zip(*pairs)
    print(f"n={len(pairs)}  quadratic kappa={weighted_kappa(list(a), list(b)):.3f}  "
          f"linear kappa={weighted_kappa(list(a), list(b), 'linear'):.3f}  "
          f"exact agreement={np.mean(np.array(a) == np.array(b)):.2f}")
    print("rows = LLM grade, cols = hand grade")
    for g in GRADES:
        print(g, [sum(1 for x, y in pairs if x == g and y == h) for h in GRADES])
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--n", type=int, default=150)
    ap.add_argument("--kappa", action="store_true")
    args = ap.parse_args(argv)
    if args.kappa:
        return report()
    if not SAMPLE.exists():
        SAMPLE.write_text(json.dumps([public_view(r) for r in stratified_sample(load_jsonl(JUDGMENTS), args.n,
                                                                               random.Random(670))]), encoding="utf8")
    sample = json.loads(SAMPLE.read_text(encoding="utf8"))
    done = {(h["qid"], h["key"]) for h in load_jsonl(HAND)} if HAND.exists() else set()
    queries = {q["qid"]: q for q in load_jsonl(QUERIES)}
    by_key = {d.key: d for d in load_corpus()}
    print(SYSTEM.split("\n\n")[1], "\n(q to quit)\n")
    with HAND.open("a", encoding="utf8") as out:
        for n, s in enumerate(sample, 1):
            if (s["qid"], s["key"]) in done:
                continue
            q = queries[s["qid"]]
            brief = candidate_brief("", by_key[s["key"]])
            brief.pop("id")
            print(f"--- {n}/{len(sample)}  QUERY: {q['query']!r}  (searcher in {q['viewer']['city']})")
            print(json.dumps(brief, indent=1, ensure_ascii=False))
            while (ans := input("grade 0-4> ").strip()) not in {"0", "1", "2", "3", "4", "q"}:
                pass
            if ans == "q":
                return 0
            out.write(json.dumps({**s, "label": int(ans)}) + "\n")
            out.flush()
    return report()


if __name__ == "__main__":
    sys.exit(main())
