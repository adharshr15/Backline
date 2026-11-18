"""End-to-end latency through Express, learned vs legacy (target: learned p95 < 200 ms).

Needs the research backend (default http://localhost:3000, RANKING_URL set) and the
ranking service (default http://127.0.0.1:8700) running.

    python -m bench.latency                     # test-split queries, 8 users
    python -m bench.latency --feed-repeats 5 --api http://localhost:3000

Measures:
  search   GET /search?q=..&ranker=..   (test-split queries; each once per ranker)
  feed     GET /feed?profileType=user&profileId=..&ranker=..   (first page)
  service  POST <service>/search directly: the ranking service's share of the time

Requests are paced under the backend's 200/min per-IP limit and spread across
several logged-in users for the 60/min per-user search limit. Rankers alternate
request by request so warm-up and drift affect both equally. `fallbacks` counts
learned requests that the backend answered with legacy (service slow or down).
Writes results/latency.csv.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from statistics import mean

from backline_rank.corpus import load_jsonl

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
RESULTS = ROOT / "results"
RANKERS = ["learned", "legacy"]
COLUMNS = ["endpoint", "ranker", "n", "errors", "fallbacks", "mean_ms", "p50_ms", "p95_ms", "p99_ms", "max_ms"]


@dataclass
class Sample:
    endpoint: str
    ranker: str
    ms: float
    status: int
    answered: str | None  # the `ranker` the response says answered


def percentile(xs, p: float) -> float:
    """Nearest-rank percentile."""
    if not xs:
        raise ValueError("percentile of an empty list")
    s = sorted(xs)
    return s[max(0, math.ceil(p / 100 * len(s)) - 1)]


def summarize(samples: list[Sample]) -> list[dict]:
    groups: dict[tuple[str, str], list[Sample]] = {}
    for s in samples:
        groups.setdefault((s.endpoint, s.ranker), []).append(s)
    rows = []
    for (endpoint, ranker), ss in groups.items():
        ok = [s for s in ss if 200 <= s.status < 300]
        ms = [s.ms for s in ok]
        row = {"endpoint": endpoint, "ranker": ranker, "n": len(ok), "errors": len(ss) - len(ok),
               "fallbacks": sum(1 for s in ok if ranker == "learned" and s.answered == "legacy")}
        if ms:
            row |= {"mean_ms": round(mean(ms), 1), "p50_ms": round(percentile(ms, 50), 1),
                    "p95_ms": round(percentile(ms, 95), 1), "p99_ms": round(percentile(ms, 99), 1),
                    "max_ms": round(max(ms), 1)}
        rows.append(row)
    return rows


def schedule(items: list, rankers: list[str], tokens: list[str]) -> list[tuple]:
    """Every item once per ranker, rankers alternating, tokens round-robin."""
    plan = [(item, r) for item in items for r in rankers]
    return [(item, r, tokens[i % len(tokens)]) for i, (item, r) in enumerate(plan)]


class Client:
    def __init__(self, interval: float):
        self.interval = interval
        self.last = 0.0

    def request(self, url: str, *, token: str | None = None, body: dict | None = None) -> tuple[int, float, dict | None]:
        """(status, milliseconds, json) with pacing and retry on 429. Timing covers the body read."""
        for attempt in range(4):
            wait = self.last + self.interval - time.perf_counter()
            if wait > 0:
                time.sleep(wait)
            headers = {"Content-Type": "application/json"}
            if token:
                headers["Authorization"] = f"Bearer {token}"
            data = json.dumps(body).encode() if body is not None else None
            req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
            t0 = time.perf_counter()
            try:
                with urllib.request.urlopen(req, timeout=10) as res:
                    raw = res.read()
                    status = res.status
            except urllib.error.HTTPError as e:
                raw, status = e.read(), e.code
            ms = (time.perf_counter() - t0) * 1000
            self.last = time.perf_counter()
            if status == 429 and attempt < 3:
                time.sleep(10)
                continue
            try:
                payload = json.loads(raw) if raw else None
            except ValueError:
                payload = None
            return status, ms, payload
        raise AssertionError("unreachable")


def bench_users(n: int) -> list[dict]:
    """Distinct viewers of the test queries (so they exist in the research DB), in order."""
    by_id = {e["id"]: e for e in load_jsonl(DATA / "entities.jsonl") if e["kind"] == "USER"}
    seen, out = set(), []
    for q in load_jsonl(DATA / "queries.jsonl"):
        uid = (q.get("viewer") or {}).get("id")
        if uid in by_id and uid not in seen:
            seen.add(uid)
            out.append(by_id[uid])
        if len(out) == n:
            break
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--api", default="http://localhost:3000")
    ap.add_argument("--service", default="http://127.0.0.1:8700")
    ap.add_argument("--users", type=int, default=8, help="logins (auth allows 20 per 15 min)")
    ap.add_argument("--password", default="password", help="research seed password")
    ap.add_argument("--split", default="test", choices=["train", "val", "test", "all"])
    ap.add_argument("--feed-repeats", type=int, default=3)
    ap.add_argument("--warmup", type=int, default=5, help="untimed requests per endpoint first")
    ap.add_argument("--interval", type=float, default=0.32, help="seconds between backend requests")
    ap.add_argument("--target-ms", type=float, default=200.0)
    ap.add_argument("--out", type=Path, default=RESULTS / "latency.csv")
    args = ap.parse_args(argv)

    client = Client(args.interval)
    try:
        status, _, health = client.request(f"{args.service}/health")
    except OSError as e:
        print(f"ranking service unreachable at {args.service}: {e}", file=sys.stderr)
        return 1
    if status != 200 or not (health or {}).get("search"):
        print(f"ranking service not ready: {status} {health}", file=sys.stderr)
        return 1

    users = []
    for u in bench_users(args.users):
        try:
            status, _, body = client.request(f"{args.api}/auth/login", body={
                "email": f"{u['username']}@research.backline.test", "password": args.password})
        except OSError as e:
            print(f"backend unreachable at {args.api}: {e}", file=sys.stderr)
            return 1
        if status == 200 and body and body.get("token"):
            users.append((u["id"], body["token"]))
        else:
            print(f"login failed for {u['username']}: {status} {body}", file=sys.stderr)
    if not users:
        print("no logins succeeded: is the backend on the research database?", file=sys.stderr)
        return 1
    tokens = [t for _, t in users]

    queries = [q for q in load_jsonl(DATA / "queries.jsonl") if args.split == "all" or q["split"] == args.split]
    search_url = lambda q, r: f"{args.api}/search?" + urllib.parse.urlencode({"q": q["query"], "ranker": r, "limit": 20})
    feed_url = lambda uid, r: f"{args.api}/feed?" + urllib.parse.urlencode(
        {"profileType": "user", "profileId": uid, "ranker": r, "limit": 20})

    for q, r, t in schedule(queries[:args.warmup], RANKERS, tokens):
        client.request(search_url(q, r), token=t)
    for uid, t in users[:args.warmup]:
        for r in RANKERS:
            client.request(feed_url(uid, r), token=t)

    samples: list[Sample] = []
    plan = schedule(queries, RANKERS, tokens)
    print(f"search: {len(plan)} requests ({len(queries)} queries x {len(RANKERS)} rankers, {len(users)} users)")
    for q, r, t in plan:
        status, ms, body = client.request(search_url(q, r), token=t)
        samples.append(Sample("search", r, ms, status, (body or {}).get("ranker")))

    feed_plan = [(uid, t, r) for _ in range(args.feed_repeats) for uid, t in users for r in RANKERS]
    print(f"feed: {len(feed_plan)} requests")
    for uid, t, r in feed_plan:
        status, ms, body = client.request(feed_url(uid, r), token=t)
        samples.append(Sample("feed", r, ms, status, (body or {}).get("ranker")))

    direct = Client(0.0)
    for q in queries:
        v = q.get("viewer") or {}
        status, ms, _ = direct.request(f"{args.service}/search", body={
            "q": q["query"], "viewer": {"type": "user", "id": v.get("id", "anon"), "city": v.get("city")}, "limit": 20, "offset": 0})
        samples.append(Sample("service_search", "learned", ms, status, "learned"))

    rows = summarize(samples)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS)
        w.writeheader()
        w.writerows(rows)

    print(f"\n{'endpoint':<15}{'ranker':<9}{'n':>5}{'err':>5}{'fb':>5}{'p50':>8}{'p95':>8}{'p99':>8}")
    for r in rows:
        print(f"{r['endpoint']:<15}{r['ranker']:<9}{r['n']:>5}{r['errors']:>5}{r['fallbacks']:>5}"
              f"{r.get('p50_ms', '-'):>8}{r.get('p95_ms', '-'):>8}{r.get('p99_ms', '-'):>8}")
    print(f"wrote {args.out}")
    worst = max((r.get("p95_ms", math.inf) for r in rows if r["ranker"] == "learned" and r["endpoint"] != "service_search"),
                default=math.inf)
    print(f"learned p95 {'meets' if worst < args.target_ms else 'MISSES'} the {args.target_ms:.0f} ms target ({worst} ms)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
