# Deploying the LCDA AI chat app to Render

The app is production-build-verified (`npm run build` passes). Deploy needs **your**
GitHub and Render accounts and your API keys as secrets — those can't be set for
you. This is the turnkey path; `render.yaml` already encodes the service + disk.

## What persists where
- **Persistent disk** (`DATA_DIR=/data`): the SQLite chat store (`app.db`, durable —
  DELETE journal mode), the dataset files (`dataset/dataset.json`, `gis-properties.json`,
  `esri-area-data.json`, `infographic-facts.json`, + any manual `overrides.json`), the
  spend ledger (`ai-usage.json`), and the API caches (Census variable catalog, county
  adjacency, QCEW titles, BEA tables). The disk is why chats and the dataset survive
  redeploys.
- **Not in git**: `.env` (secrets) and all of `/data/` — by design (see `.gitignore`).
- **Seeded from git** (`seed/dataset/`): the four dataset files above ship in the repo
  and are copied onto the disk on first boot by `scripts/seed-data.mjs` (npm `prestart`).
  Why this exists: a fresh disk is empty, and `scrape:apply` only regenerates
  `dataset.json` — the GIS, ESRI, and infographic files are built from local captures
  that can't be rebuilt on the server, so the app would otherwise ship with maps and
  LCDA-specific data dark. The seed is **copy-if-absent**: it fills gaps only, never
  overwrites a scrape refresh, an operator override, or anything already on the disk.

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
   `FRED_API_KEY`. Copy the values from your local `.env`. (`AI_BUDGET_USD` is set to
   `30` and `COMPOSER_MODE=live` in `render.yaml` — adjust the budget here if you want.)
4. **Deploy.** First build runs `npm install && npm run build`, then `npm start`. The
   `prestart` hook (`scripts/seed-data.mjs`) runs first and copies the four bundled
   dataset files from `seed/dataset/` onto the empty disk — so the app is **fully
   functional on first boot**, maps included. Watch the deploy log for `[seed] Seeded …`.
5. **(Optional) Refresh the scraped dataset.** The seed ships a recent `dataset.json`;
   to re-scrape the live site later, in the Render Shell:
   ```
   npm run scrape:apply
   ```
   It rewrites `dataset/dataset.json` (with backup; any `overrides.json` reapplied on
   top). The GIS / ESRI / infographic files are refreshed by re-running their local
   build scripts and committing the updated `seed/dataset/` file, not on the server.
   The API caches build themselves on first use — no seeding needed.
6. **Verify**: open the URL, ask "What is the median household income in Liberty
   County?" — expect a verified, sourced answer. Watch the spend ledger; you'll be
   alerted in-app as it approaches `AI_BUDGET_USD`.

## Notes
- The disk pins the service to one instance — correct for a single-operator tool.
- To change the spend cap, edit `AI_BUDGET_USD` in the Render env (no redeploy of code).
- Model is Claude Opus 4.8 ($5/$25 per MTok — set by the `MODEL` constant in `lib/ai/anthropic.mjs`; pricing is a per-model table keyed off the response's reported model, so switching models is a one-line `MODEL` change). Keep the Anthropic balance funded. Note `render.yaml` ships `AI_BUDGET_USD="10"` — set the cap you actually want in the Render env.
