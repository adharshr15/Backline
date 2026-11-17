"""Robustness study: does the learned feed still win when the simulated world changes?

Exports one corpus per generator setting (template text; the feed never reads text),
re-runs train/feed.py on each, and collects the "all"-subset rows into one table.

    python -m train.robustness                # every variant below
    python -m train.robustness --only noise12

Writes results/feed_robustness.csv (variant x system).
"""
from __future__ import annotations

import argparse
import csv
import subprocess
import sys
from pathlib import Path

from train import feed

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT.parent / "backend"
VARIANTS_DIR = ROOT / "data-variants"
NOW = "2026-11-09T18:00:00Z"
VARIANTS = {
    "noise12": ["--noise=1.2"],            # twice the behavioural noise
    "popbias2": ["--popularity-bias=2"],   # choices driven harder by popularity
    "travel": ["--local-bias=0.5"],        # users follow and attend far more out of town
    "seed7": ["--seed=7"],                 # same settings, different world
}
TSX = BACKEND / "node_modules" / ".bin" / ("tsx.cmd" if sys.platform == "win32" else "tsx")


def export(tag: str, flags: list[str]) -> Path:
    out = VARIANTS_DIR / tag
    if not (out / "manifest.json").exists():
        subprocess.run([str(TSX), "scripts/seed-research.ts", "--export-only", f"--now={NOW}", f"--out={out}", *flags],
                       cwd=BACKEND, check=True)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", nargs="*", default=list(VARIANTS))
    args = ap.parse_args(argv)
    rows = []
    for tag in args.only:
        data = export(tag, VARIANTS[tag])
        print(f"\n=== {tag} ({' '.join(VARIANTS[tag])})", flush=True)
        feed.main(["--data", str(data), "--tag", tag])
        with (feed.RESULTS / f"feed_test_{tag}.csv").open(encoding="utf8") as f:
            rows += [{"variant": tag, **r} for r in csv.DictReader(f) if r["subset"] == "all"]
    base = feed.RESULTS / "feed_test.csv"
    if base.exists():
        with base.open(encoding="utf8") as f:
            rows = [{"variant": "default", **r} for r in csv.DictReader(f) if r["subset"] == "all"] + rows
    out = feed.RESULTS / "feed_robustness.csv"
    with out.open("w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)
    print(f"\nWrote {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
