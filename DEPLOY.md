# Deploying the LCDA AI chat app to Render

The app is production-build-verified (`npm run build` passes). Deploy needs **your**
GitHub and Render accounts and your API keys as secrets — those can't be set for
you. This is the turnkey path; `render.yaml` already encodes the service + disk.

## What persists where
- **Persistent disk** (`DATA_DIR=/data`): the SQLite chat store (`app.db`, durable —
  DELETE journal mode), the scraped dataset (`dataset/dataset.json` + your manual
  `overrides.json`), the spend ledger (`ai-usage.json`), and the API caches
  (Census variable catalog, county adjacency, QCEW titles, BEA tables). The disk is
  why chats and the dataset survive redeploys.
- **Not in git**: `.env` (secrets) and all of `/data/` — by design (see `.gitignore`).

## Steps
1. **Push the repo to GitHub** (the project is already a git repo on `main`).
   Before pushing, confirm `.env` is NOT tracked (`.gitignore` excludes it):
   ```
   git status --ignored | grep .env   # .env should appear under ignored files
   ```
2. **Create the service on Render**: New + → Blueprint → select the repo. Render reads
   `render.yaml` (web service + 1 GB disk at `/data`). Pick a **paid plan** (disks
   aren't available on free) and your region.
3. **Set the secret env vars** (Environment tab) — the `sync: false` keys in
   `render.yaml`: `ANTHROPIC_API_KEY`, `CENSUS_API_KEY`, `BEA_API_KEY`, `BLS_API_KEY`,
   `FRED_API_KEY`. Copy the values from your local `.env`. (Keep `AI_BUDGET_USD` and
   `COMPOSER_MODE=live` as set.)
4. **Deploy.** First build runs `npm install && npm run build`, then `npm start`.
5. **Seed the dataset onto the disk** (the disk starts empty). In the Render Shell:
   ```
   npm run scrape:apply
   ```
   This runs the independent scraper, writing `dataset/dataset.json` to `/data`.
   (Re-run later to refresh; manual `overrides.json` corrections are reapplied on top.)
   The API caches build themselves on first use — no seeding needed.
6. **Verify**: open the URL, ask "What is the median household income in Liberty
   County?" — expect a verified, sourced answer. Watch the spend ledger; you'll be
   alerted in-app as it approaches `AI_BUDGET_USD`.

## Notes
- The disk pins the service to one instance — correct for a single-operator tool.
- To change the spend cap, edit `AI_BUDGET_USD` in the Render env (no redeploy of code).
- Model is Claude Opus 4.8 ($5/$25 per MTok — set by the `MODEL` constant in `lib/ai/anthropic.mjs`; pricing is a per-model table keyed off the response's reported model, so switching models is a one-line `MODEL` change). Keep the Anthropic balance funded. Note `render.yaml` ships `AI_BUDGET_USD="10"` — set the cap you actually want in the Render env.
