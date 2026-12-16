# Backline ranking service

A Python service that powers learned search and Home-feed ranking. It returns only
ranked `(type, id, score)` tuples. The Express backend keeps auth, visibility checks
and hydration. It calls this service with a 250 ms timeout and falls back to its own
heuristics when the service is unset, down or slow. Set `RANKING_URL` in
`backend/.env` to turn it on.

## Layout

```
backline_rank/
  api/          FastAPI app (the service)
  serving.py    SearchRanker / FeedRanker used by the API
  retrieval/    BM25F, trigram and MiniLM first-stage retrieval
  feed/         Home-feed candidates, features and the Explore heuristic
  features.py   search LTR features
  training/     model training (search LambdaMART, feed LightGBM)
  labeling/     LLM text generation, query set, pooling and relevance judging
  evaluation.py offline search metrics
data/           corpus export (gitignored) plus committed LLM text and labels
models/         trained models and the MiniLM cache (gitignored)
tests/
```

## Setup

```
python -m venv .venv
.venv/Scripts/python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
.venv/Scripts/python -m pip install -r requirements-dev.txt    # requirements.txt to only run the API
```

Run every command below from `ranking/` with the venv's Python.

## Run

```
uvicorn backline_rank.api.app:create_default --factory --host 127.0.0.1 --port 8700
```

Set `RANKING_EMBED=0` to skip MiniLM (faster start, no semantic features). Only bind it to localhost.

- `POST /search {q, viewer?, types?, city?, state?, limit, offset}`
- `POST /feed {viewer, pool: ["post:<id>", "show:<id>"], expand, limit}`: reorders the backend's Home-feed pool. With `expand` it also adds ALS, content and popular items.
- `GET /health`, `POST /reload`

## Build the data and models

The service loads a corpus export from `data/` and models from `models/`:

1. In `backend/`, point `.env.research` at a Postgres database whose name contains `research`, then export and load the corpus. The backend has to run against this database so ids match the service:
   ```
   npm run research:db && npm run research:export && npm run research:load
   ```
2. Train:
   ```
   python -m backline_rank.training.search    # -> models/search_lambdamart.txt
   python -m backline_rank.training.feed      # -> models/feed_lgbm.txt
   ```
   Metrics go to `results/` (gitignored).

`data/text_cache.jsonl` (LLM-written bios) and the search labels (`queries.jsonl`,
`pool.json`, `judgments.jsonl`) are committed because LLM output is not reproducible.
To regenerate them, use `backline_rank.labeling` (`gen_text`, `gen_queries`, `pool`,
`judge`). See each module's docstring. Regenerating the queries invalidates the labels.

## Test

```
python -m pytest
```
