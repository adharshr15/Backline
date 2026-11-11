# Backline ranking (CSCE 670)

Learned search and Home-feed ranking for Backline. See the project proposal for goals.

## Phase 1: research corpus

1. Create a Postgres database whose name contains `research` and point
   `backend/.env.research` at it (`DATABASE_URL=postgresql://.../backline_research`).
2. In `backend/`:
   ```
   npm run research:db                                        # apply migrations
   npm run seed:research -- --export-only --now=2026-11-09T18:00:00Z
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
   npm run seed:research -- --now=2026-11-09T18:00:00Z
   ```

Pass the same `--now` (and generator options) every time so ids, timestamps and the
interaction log line up with the cached text. `taste_profiles.json` is held-out
ground truth: rankers must never read it.

Generator knobs for the robustness study: `--seed`, `--popularity-bias`, `--noise`,
`--local-bias`, `--scale`.

## Tests

`python -m pytest tests` here; `npm run test:unit` in `backend/` covers the generator.
