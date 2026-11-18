# Demo run sheet (about 6 minutes)

Learned search and Home feed in Backline, shown side by side with the original
heuristics using the dev "Ranking: Learned / Legacy" pill.

## Before the slot (10 min ahead)

1. **Ranking service.** In `ranking/`:
   ```powershell
   $env:HF_HOME = "$PWD\models\hf"
   .venv\Scripts\python -m uvicorn service.app:create_default --factory --host 127.0.0.1 --port 8700
   ```
2. **Backend.** In `backend/`:
   ```powershell
   $env:DATABASE_URL = ((Get-Content .env.research | Select-String '^DATABASE_URL=').Line -replace '^DATABASE_URL="?([^"]*)"?$', '$1')
   $env:RANKING_URL = "http://127.0.0.1:8700"
   npm run dev
   ```
3. **Web app.** In `frontend/backline`, run `npx expo start --web`, then open http://localhost:8081.
4. **Log in** as `jamieking@research.backline.test` with the password `password` (Jamie King, Austin).
5. **Warm up.** Run two or three searches on Explore with **Learned**.
   - The first learned call after the service sits idle can take longer than the 250 ms budget. When that happens the app answers with legacy and the pill reads "(fallback)".
6. **Pre-load.** Open `ranking/results/report/` (the figures) in a second window.

## Script

| # | Do | Expect | Say |
|---|---|---|---|
| 1 | Explore, pill on **Legacy**, search `Holow Meridian Choir` | Nothing | The old search matches name substrings only, so a single typo returns nothing. That happens on 475 of our 600 test queries. |
| 2 | Tap the pill to **Learned** and search again | *Hollow Meridian Choir* (band) first, then their upcoming shows | Character trigrams catch the typo, and LambdaMART weighs them against BM25F. Typo-query NDCG@10 goes from 0.04 to 0.93. |
| 3 | Search `shoegaze bands houston` on Legacy, then on Learned | Legacy: nothing. Learned: Houston shoegaze bands | The learned ranker reads genre and city out of the query, a match the old name-only search can't make. Genre+location NDCG@10 goes from 0 to 0.81. |
| 4 | Learned: search `bass amp for rent` | Gear listings: Ampeg SVT head, 8x10 cab... | Search now covers gear listings, which the old `/search` never returned. |
| 5 | Learned: search `small bar with outdoor stage for country` | Venues | Descriptive queries rely on BM25F over bios plus MiniLM similarity. NDCG@10 goes from 0 to 0.73. |
| 6 | Home, pill on **Legacy** | A wall of the newest reposts | The old feed is reverse-chronological, so whoever reposted last wins. |
| 7 | Tap the pill to **Learned** | A followed artist's post first, then a mix of reposts and Austin-scene shows | Same items, re-ranked by a GBDT trained on simulated engagement, with a per-owner cap for diversity. Offline NDCG@10 is 0.26 vs 0.13 for the best heuristic. |
| 8 | Stop the ranking service (Ctrl+C), then search on Learned | Results still come back; the pill reads "Learned (fallback)" | Express owns auth and visibility and calls the model service with a 250 ms timeout. If the service fails, it falls back to the heuristics, so the app never breaks. |
| 9 | Show `fig_search_systems`, `fig_feed_systems` and `fig_latency` | | The headline numbers are below. |

**Headline numbers** (test split):
- **Search NDCG@10:** 0.848 for LambdaMART, vs 0.679 for BM25F and 0.177 for legacy.
- **Feed NDCG@10:** 0.262 learned vs 0.131 for the best heuristic. Learned wins on all 5 regenerated corpora.
- **Cold start:** 0.11 vs 0.08.
- **Label quality:** LLM judge vs hand labels, quadratic κ = 0.62.
- **Latency:** learned p95 through Express is 82 ms for search and 114 ms for feed, against a 200 ms target.

## Don't promise

- **Cold start is offline-only.** In the app the learned feed *re-ranks* the user's network items; it doesn't add new ones (`expand: false`). A brand-new account with no follows sees an empty Home feed in both modes, so quote the cold-start result from the figure instead.
- **Filtered searches use legacy.** Searches with genre, craft, for-hire or scene filters run the old ranker, because the model wasn't trained on filters.
- **The data is synthetic.** It's a simulated corpus with LLM-written text and LLM relevance labels, checked against 150 hand labels.

## Restart step 8

Restart the ranking service (Before the slot, step 1) and do one warm-up search.
