# Backline ranking (CSCE 670)

Learned search and Home-feed ranking for Backline. See the project proposal for goals.

## Phase 1: research corpus

1. Create a Postgres database whose name contains `research` and point
   `backend/.env.research` at it (`DATABASE_URL=postgresql://.../backline_research`).
2. In `backend/`:
   ```
   npm run research:db                                        # apply migrations
   npm run research:export   # pinned --now=2026-11-09T18:00:00Z
   ```
   Writes `ranking/data/{manifest.json,entities.jsonl,interactions.jsonl,taste_profiles.json}`.
3. In `ranking/` (needs `ANTHROPIC_API_KEY`, or use `--mode cli`):
   ```
   pip install -r requirements.txt
   python -m data_gen.gen_text --mode sync --limit 10   # spot-check a few per kind
   python -m data_gen.gen_text                          # the rest, via Message Batches
   python -m data_gen.gen_text --mode cli               # or: no API key, uses your claude.ai login via Claude Code
   ```
   Appends LLM-written text to `data/text_cache.jsonl` (committed: LLM output is not reproducible).
4. Back in `backend/`, load everything (TRUNCATEs the research DB):
   ```
   npm run research:load     # same pinned --now
   ```

Pass the same `--now` (and generator options) every time so ids, timestamps and the
interaction log line up with the cached text. `taste_profiles.json` is held-out
ground truth: rankers must never read it.

Generator knobs for the robustness study: `--seed`, `--popularity-bias`, `--noise`,
`--local-bias`, `--scale`.

## Setup

```
python -m venv .venv
.venv/Scripts/python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m pip install -r requirements.txt
```
Run everything below from `ranking/` with `.venv/Scripts/python`. The MiniLM model is
downloaded to `models/hf/` and document embeddings are cached in `data/cache/`.

## Phase 2: search baselines and labels

Do this **after** the LLM text is in `text_cache.jsonl` and re-exported (Phase 1, steps 3-4
with `--export-only`): name and typo queries are built from entity names, so changing the
text afterwards invalidates the queries and every label.

```
python -m data_gen.gen_queries        # 600 queries, 5 intents, 60/20/20 split -> data/queries.jsonl
python -m data_gen.pool               # top-30 of every baseline + seed      -> data/pool.json
python -m data_gen.judge              # LLM grades 0-4 (Sonnet, resumable)   -> data/judgments.jsonl
python -m data_gen.hand_label         # you grade 150 pairs; --kappa reports weighted Cohen's kappa
python -m eval.search_eval            # NDCG@10, MRR, Recall@50 per system x intent -> results/
```
All LLM steps default to `--mode cli` (claude.ai login via Claude Code); `--mode api` uses
`ANTHROPIC_API_KEY`. `gen_queries --force` moves the old pool and labels to `data/stale-*/`.
To add a system to the pool later (legacy Express, a trained model), save its run as JSON
`{qid: [doc keys]}` and pass it with `pool --runs`; only new pairs get judged.

Baselines (`backline_rank/systems.py`): BM25F, pg_trgm-equivalent trigram, MiniLM, and
reciprocal-rank fusion of BM25F with each. The legacy heuristic is measured through the
real `/search` endpoint once the research database is loaded.

## Phase 3: learning to rank for search

```
python -m train.search                # tune LambdaMART on val; test-split comparison + ablations
```
Features (`backline_rank/features.py`, ~30 in 7 groups for ablation): per-field BM25F,
exact/prefix name match, trigram similarity, MiniLM cosine, viewer city/state/distance,
city named in the query, follower and engagement counts as of `now`, follow-graph hops,
entity type, query kind words, days until show, price. Models: LightGBM lambdarank,
pointwise LightGBM regression, RankSVM. Writes `results/ltr_{test,ablation,importance}.csv`
and `models/search_lambdamart.txt`.

## Phase 4: personalized Home feed

```
python -m train.feed                  # temporal split; writes results/feed_test.csv
python -m train.feed --data DIR --tag noise1   # robustness: another generator export
```
Snapshots at `now` - 70/56/42 days (train), 28 (val), 14 (test). For each user with an
engagement in the next 14 days, candidates come from the shipped Home-feed pools
(`network`, reproduced from state), ALS on user x profile interactions, genre-content
similarity, and local/global popularity. LightGBM (binary and lambdarank) on 26 features,
then the Explore per-owner block cap (`+diversity`). Baselines: chronological (feedMerge),
local popularity, the Explore heuristic (Python port, parity-tested), ALS alone. Subsets:
`light` (<= 5 follows) and `cold` (history hidden: scenes only).

For the robustness study, export alternative corpora from `backend/` with
`npx tsx scripts/seed-research.ts --export-only --now=2026-11-09T18:00:00Z --noise=1.2 --out=../ranking/data-noise12`
(copy `text_cache.jsonl` there first if you want LLM text), then pass `--data`.

Robustness: `python -m train.robustness` exports each generator variant to
`data-variants/<tag>/` (noise 1.2, popularity bias 2, local bias 0.5, seed 7), re-runs the
feed experiment on it, and writes `results/feed_robustness.csv`.

## Phase 5: ranking service

```
uvicorn service.app:create_default --factory --port 8700   # RANKING_EMBED=0 to skip MiniLM
```
Loads `models/search_lambdamart.txt` and `models/feed_lgbm.txt` (from `train.search` /
`train.feed`) over the exported corpus. It only returns ranked `(type, id, score)`; the
backend keeps auth, visibility checks and hydration, and falls back to its heuristics
when the service is down or slow. Bind it to localhost.

- `POST /search {q, viewer?, types?, city?, state?, limit, offset}`
- `POST /feed {viewer, pool: ["post:<id>", "show:<id>"], expand, limit}`: reorders the
  backend's Home-feed pool; with `expand` it also adds ALS/content/popular items.
  Unknown keys stay, unscored, after the ranked ones.
- `GET /health`, `POST /reload`

## Tests

`python -m pytest tests` here; `npm run test:unit` in `backend/` covers the generator.

## Phase 6: latency and report

```
python -m bench.latency     # needs the research backend (:3000, RANKING_URL set) and the service (:8700)
python -m eval.report       # results/report/tables.md + fig_*.png from results/*.csv
```
`bench.latency` logs in as 8 research users (seed password `password`), sends every
test-split query to `/search` and each user's first `/feed` page once per ranker
(alternating, paced under the rate limits), and times the service's `/search` directly.
Writes `results/latency.csv`; the target is learned p95 < 200 ms.
