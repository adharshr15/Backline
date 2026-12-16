"""Train and evaluate the personalized Home feed ranker on a temporal split.

Each window takes a snapshot at as_of, builds every user's candidates from state at
as_of, and labels a candidate positive when the user likes/comments (posts) or
RSVPs/reposts (shows) it within the next 14 days.

    windows (days before corpus `now`): test 14, val 28, train 42 / 56 / 70
    training weights decay with window age (1, 0.8, 0.64); 20% of training users are
    also added "cold" (history hidden) so the model learns the no-history case.

    python -m backline_rank.training.feed
    python -m backline_rank.training.feed --data DIR --tag TAG    # train on another corpus export

Outputs results/feed_test.csv, results/feed_importance.csv, models/feed_lgbm.txt.
"""
from __future__ import annotations

import argparse
import csv
import json
import random
import sys
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

import lightgbm as lgb
import numpy as np

from backline_rank import metrics
from backline_rank.corpus import DATA
from backline_rank.feed import metrics as fm
from backline_rank.feed.candidates import ALS, CandidateIndex
from backline_rank.feed.explore import block_rerank, rank_posts
from backline_rank.feed.features import COL, FEATURES, explore_candidate, featurize, followed_genres
from backline_rank.feed.world import World
from backline_rank.ltr import LGB_DEFAULTS

ROOT = Path(__file__).resolve().parents[2]
RESULTS, MODELS = ROOT / "results", ROOT / "models"
HORIZON = timedelta(days=14)
TRAIN_OFFSETS, VAL_OFFSET, TEST_OFFSET = (42, 56, 70), 28, 14
DECAY = 0.8
NEG_PER_USER = 50
COLD_SHARE = 0.2
LIGHT_FOLLOWS = 5
K = 10


@dataclass
class Rows:
    X: np.ndarray
    y: np.ndarray
    w: np.ndarray
    groups: list[int]


@dataclass
class UserEval:
    user: str
    keys: list[str]
    X: np.ndarray
    cands: list
    relevant: set[str]
    light: bool
    view: object


def snapshot(world: World, offset_days: int):
    as_of = world.now - timedelta(days=offset_days)
    state = world.state(as_of)
    return state, CandidateIndex(state), ALS(state), world.labels(as_of, HORIZON)


def training_rows(world: World, offset: int, weight: float, rng: random.Random) -> Rows:
    state, index, als, labels = snapshot(world, offset)
    Xs, ys, groups = [], [], []
    users = sorted(labels)
    for u in users:
        for cold in ([False, True] if rng.random() < COLD_SHARE else [False]):
            view = state.user(u, cold=cold)
            cands = index.candidates(view, None if cold else als)
            pos = [c for c in cands if c.item.key in labels[u]]
            neg = [c for c in cands if c.item.key not in labels[u]]
            if not pos or not neg:
                continue
            neg = rng.sample(neg, min(NEG_PER_USER, len(neg)))
            chosen = pos + neg
            Xs.append(featurize(state, view, chosen, None if cold else als))
            ys.append(np.array([1] * len(pos) + [0] * len(neg)))
            groups.append(len(chosen))
    print(f"window -{offset}d: {len(groups)} user lists, {sum(map(len, ys))} rows", file=sys.stderr)
    X, y = np.vstack(Xs), np.concatenate(ys)
    return Rows(X, y, np.full(len(y), weight), groups)


def eval_users(world: World, offset: int, cold: bool = False) -> tuple[list[UserEval], object]:
    state, index, als, labels = snapshot(world, offset)
    out = []
    for u in sorted(labels):
        view = state.user(u, cold=cold)
        cands = index.candidates(view, None if cold else als)
        X = featurize(state, view, cands, None if cold else als)
        out.append(UserEval(u, [c.item.key for c in cands], X, cands, labels[u],
                            len(state.follows.get(u, ())) <= LIGHT_FOLLOWS, view))
    return out, state


def concat(rows: list[Rows]) -> Rows:
    return Rows(np.vstack([r.X for r in rows]), np.concatenate([r.y for r in rows]),
                np.concatenate([r.w for r in rows]), [g for r in rows for g in r.groups])


def order(scores: np.ndarray, keys: list[str]) -> list[str]:
    return [keys[i] for i in np.lexsort((np.array(keys), -scores))]


def system_runs(evals: list[UserEval], state, models: dict) -> dict[str, list[list[str]]]:
    world = state.world
    owner = lambda k: world.items[k].owner
    runs: dict[str, list[list[str]]] = {n: [] for n in ["chronological", "popularity", "explore", "als", *(
        f"{m}{suffix}" for m in models for suffix in ("", "+diversity"))]}
    for ue in evals:
        net = [(c.activity, c.item.key) for c in ue.cands if "network" in c.sources]
        runs["chronological"].append([k for _, k in sorted(net, key=lambda x: (-x[0].timestamp(), x[1]))])
        # Local popularity: the user's scenes first, then last week's engagement, then all-time.
        pop = ue.X[:, COL["scene_followed"]] * 1000 + ue.X[:, COL["log_engagement_7d"]] * 10 + ue.X[:, COL["log_engagement"]]
        runs["popularity"].append(order(pop, ue.keys))
        view = ue.view
        fg = followed_genres(state, view)
        runs["explore"].append([p.id for p in rank_posts([explore_candidate(state, view, c, fg) for c in ue.cands],
                                                         state.as_of)])
        runs["als"].append(order(np.nan_to_num(ue.X[:, COL["als_score"]], nan=-1e9), ue.keys))
        for name, model in models.items():
            s = model.predict_proba(ue.X)[:, 1] if hasattr(model, "predict_proba") else model.predict(ue.X)
            ranked = order(s, ue.keys)
            runs[name].append(ranked)
            runs[f"{name}+diversity"].append(block_rerank(ranked, owner, limit=50))
    return runs


def score(runs: dict[str, list[list[str]]], evals: list[UserEval], state, subset: str) -> list[dict]:
    world = state.world
    genres = {k: set(it.genres) for k, it in world.items.items()}
    owners = {k: it.owner for k, it in world.items.items()}
    catalog = len(state.live)
    out = []
    for name, rs in runs.items():
        out.append({"system": name, "subset": subset, "users": len(evals),
                    "ndcg@10": float(np.mean([metrics.ndcg(r, {k: 1 for k in ue.relevant}, K) for r, ue in zip(rs, evals)])),
                    "recall@20": float(np.mean([fm.recall(r, ue.relevant, 20) for r, ue in zip(rs, evals)])),
                    "coverage@10": fm.coverage(rs, K, catalog),
                    "ild@10": float(np.mean([fm.intra_list_diversity(r, genres, K) for r in rs])),
                    "owners@10": float(np.mean([fm.owner_diversity(r, owners, K) for r in rs]))})
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=DATA)
    ap.add_argument("--tag", default="", help="suffix for result files and model files")
    args = ap.parse_args(argv)
    world = World.load(args.data)
    rng = random.Random(670)

    train = concat([training_rows(world, off, DECAY ** i, rng) for i, off in enumerate(TRAIN_OFFSETS)])
    val = training_rows(world, VAL_OFFSET, 1.0, rng)
    params = {**LGB_DEFAULTS, "num_leaves": 31, "learning_rate": 0.05}
    binary = lgb.LGBMClassifier(objective="binary", **params).fit(
        train.X, train.y, sample_weight=train.w, eval_set=[(val.X, val.y)], eval_metric="auc",
        callbacks=[lgb.early_stopping(50, verbose=False)])
    ranker = lgb.LGBMRanker(objective="lambdarank", **params).fit(
        train.X, train.y, group=train.groups, sample_weight=None, eval_set=[(val.X, val.y)], eval_group=[val.groups],
        eval_at=[10], callbacks=[lgb.early_stopping(50, verbose=False)])
    models = {"lgbm_binary": binary, "lgbm_lambdarank": ranker}

    rows = []
    evals, state = eval_users(world, TEST_OFFSET)
    runs = system_runs(evals, state, models)
    rows += score(runs, evals, state, "all")
    light = [i for i, ue in enumerate(evals) if ue.light]
    rows += score({n: [rs[i] for i in light] for n, rs in runs.items()}, [evals[i] for i in light], state, "light")
    cold_evals, cold_state = eval_users(world, TEST_OFFSET, cold=True)
    cold_runs = system_runs(cold_evals, cold_state, models)
    cold_runs.pop("als")  # no history, no ALS user vector
    rows += score(cold_runs, cold_evals, cold_state, "cold")

    tag = f"_{args.tag}" if args.tag else ""
    RESULTS.mkdir(exist_ok=True)
    MODELS.mkdir(exist_ok=True)
    cols = ["system", "subset", "users", "ndcg@10", "recall@20", "coverage@10", "ild@10", "owners@10"]
    with (RESULTS / f"feed_test{tag}.csv").open("w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, cols)
        w.writeheader()
        w.writerows({k: round(v, 4) if isinstance(v, float) else v for k, v in r.items()} for r in rows)
    with (RESULTS / f"feed_importance{tag}.csv").open("w", newline="", encoding="utf8") as f:
        w = csv.writer(f)
        w.writerow(["feature", "gain"])
        gain = binary.booster_.feature_importance("gain")
        w.writerows(sorted(((n, round(float(g), 2)) for n, g in zip(FEATURES, gain)), key=lambda r: -r[1]))
    binary.booster_.save_model(str(MODELS / f"feed_lgbm{tag}.txt"))
    (MODELS / f"feed_model{tag}.json").write_text(json.dumps({"features": FEATURES, "params": params}, indent=2))

    print(f"\n{'system':<26}{'subset':<7}{'users':>6}{'ndcg@10':>9}{'R@20':>7}{'cov@10':>8}{'ild':>6}{'own':>6}")
    for r in rows:
        print(f"{r['system']:<26}{r['subset']:<7}{r['users']:>6}{r['ndcg@10']:>9.3f}{r['recall@20']:>7.3f}"
              f"{r['coverage@10']:>8.3f}{r['ild@10']:>6.2f}{r['owners@10']:>6.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
