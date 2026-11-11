"""Learning-to-rank models over feature matrices grouped by query.

    lambdamart  LightGBM lambdarank (listwise, optimizes NDCG@10), early-stopped on val
    pointwise   LightGBM regression on the 0-4 label
    ranksvm     linear SVM on within-query pairwise differences (Joachims, 2002)
"""
from __future__ import annotations

from dataclasses import dataclass

import lightgbm as lgb
import numpy as np
from sklearn.impute import SimpleImputer
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import LinearSVC

MODELS = ("lambdamart", "pointwise", "ranksvm")
LGB_DEFAULTS = dict(n_estimators=1000, learning_rate=0.05, num_leaves=31, min_child_samples=20,
                    subsample=0.8, subsample_freq=1, colsample_bytree=0.8, random_state=670, verbose=-1)
MAX_PAIRS_PER_QUERY = 500


def pairwise(X: np.ndarray, y: np.ndarray, groups: list[int], rng: np.random.Generator | None = None,
             max_pairs: int = MAX_PAIRS_PER_QUERY) -> tuple[np.ndarray, np.ndarray]:
    """Differences x_i - x_j for pairs in the same query with y_i != y_j, in both orientations."""
    rng = rng or np.random.default_rng(670)
    diffs, signs, start = [], [], 0
    for g in groups:
        yi = y[start:start + g]
        i, j = np.triu_indices(g, k=1)
        keep = yi[i] != yi[j]
        i, j = i[keep], j[keep]
        if len(i) > max_pairs:
            pick = rng.choice(len(i), max_pairs, replace=False)
            i, j = i[pick], j[pick]
        if len(i):
            d = X[start + i] - X[start + j]
            s = np.sign(yi[i] - yi[j])
            diffs += [d, -d]
            signs += [s, -s]
        start += g
    if not diffs:
        return np.zeros((0, X.shape[1])), np.zeros(0)
    return np.vstack(diffs), np.concatenate(signs)


@dataclass
class RankSVM:
    C: float = 0.1

    def fit(self, X, y, groups):
        self.prep = make_pipeline(SimpleImputer(strategy="median", keep_empty_features=True), StandardScaler())
        Z = self.prep.fit_transform(X)
        D, s = pairwise(Z, y, groups)
        self.svm = LinearSVC(C=self.C, fit_intercept=False, max_iter=20000).fit(D, s)
        return self

    def predict(self, X):
        return self.prep.transform(X) @ self.svm.coef_.ravel()


def train(name: str, X, y, groups, Xv=None, yv=None, gv=None, **params):
    if name == "lambdamart":
        model = lgb.LGBMRanker(objective="lambdarank", **{**LGB_DEFAULTS, **params})
        fit = dict(group=groups)
        if Xv is not None:
            fit.update(eval_set=[(Xv, yv)], eval_group=[gv], eval_at=[10],
                       callbacks=[lgb.early_stopping(50, verbose=False)])
        return model.fit(X, y, **fit)
    if name == "pointwise":
        model = lgb.LGBMRegressor(**{**LGB_DEFAULTS, **params})
        fit = {}
        if Xv is not None:
            fit.update(eval_set=[(Xv, yv)], callbacks=[lgb.early_stopping(50, verbose=False)])
        return model.fit(X, y, **fit)
    if name == "ranksvm":
        return RankSVM(**params).fit(X, y, groups)
    raise ValueError(f"unknown model {name!r}")


def rank_groups(scores: np.ndarray, keys: list[list[str]]) -> list[list[str]]:
    """Split flat scores back into queries and order each query's keys (stable on ties)."""
    out, start = [], 0
    for ks in keys:
        s = scores[start:start + len(ks)]
        out.append([ks[i] for i in np.argsort(-s, kind="stable")])
        start += len(ks)
    return out
