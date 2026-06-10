# LCDA AI Chat

An AI question-and-answer app for the **Liberty County Development Authority** (Liberty County, Georgia). Users ask plain-English questions and get data-backed answers as written explanations, charts, maps, and tables.

**Guiding principle: accuracy over speed and cost.** The app refuses rather than fabricates, shows where every value came from, and makes data freshness and verification status visible.

- **System of record:** the internal LCDA dataset, scraped from [comegrow.global](https://comegrow.global/).
- **External public sources** (Census, BLS, BEA, FRED, etc.) are used on demand only when the internal dataset cannot answer reliably.
- **AI model:** Claude Fable 5 (set in `lib/ai/anthropic.mjs`; used server-side; live spend capped by `AI_BUDGET_USD`).

> This README documents only what is built today. See "Roadmap" for what is planned but not yet implemented.

---

## What exists today

### The comegrow.global scraper (system-of-record pipeline)

A standalone, independently runnable scraper that builds the internal LCDA dataset from the LCDA website. It is safe by default:

- **Dry-run by default** — prints what *would* change and writes nothing. Use `--apply` to commit.
- **Backups before apply** — the previous dataset is copied to `DATA_DIR/backups/` before any write.
- **Provenance on every fact** — each value records its source, source URL, when it was retrieved, and whether the underlying number was actually cited (most LCDA marketing stats are not, and are flagged `sourced: false`).
- **Manual corrections are preserved** — operator edits in `DATA_DIR/dataset/overrides.json` are reapplied on top of every scrape and are never silently overwritten.
- **Plain-English logging** — every fetch, parse, skip, change, and failure is explained in readable language.

#### Run it

```bash
npm install            # first time (installs cheerio + zod)
npm run scrape         # dry-run: scrape the site and show what would change
npm run scrape:diff    # dry-run with a detailed old-vs-new diff
npm run scrape:apply   # scrape and WRITE the dataset (with backup)
npm run audit          # verify the committed dataset matches the live source
npm run scrape:help    # all flags
```

Useful flags: `--limit=N` (only fetch N pages, for quick tests), `--only=parks,employers` (run selected extractors), `--no-delay` (skip politeness delay).

#### Verify accuracy (`npm run audit`)

An independent accuracy check — *not* a re-run of the scrapers. It re-fetches each record's source page and confirms **every stored value (park acreage, coordinates, employer headcounts, indicator values, staff, contact) appears verbatim in the live source**. It reports any value that has drifted from the source, and a clear summary like `116 value checks, ALL 116 passed`.

> The audit confirms *fidelity to the source*, not that the source itself is correct. The site's economic stats are uncited/undated; quantifying that is the job of the external-source cross-check (Census/BLS/BEA), which is planned, not yet built.

#### Where the data lives (`DATA_DIR`, default `./data`)

```
data/
  dataset/
    dataset.json     # the internal LCDA dataset (system of record)
    overrides.json   # manual operator corrections — reapplied on every scrape
  backups/           # timestamped dataset backups, written before each --apply
  logs/              # timestamped, human-readable scrape run logs
```

---

## Roadmap (planned — not yet built)

1. Next.js chat UI (streaming answers, history, share URLs) + server-side Claude integration
2. Structured-answer engine + custom SVG chart renderer (no chart framework)
3. Source-priority router + external data adapters (Census, BLS, BEA, FRED, …)
4. Map extras: radius/drive-time rings. (Map answer-blocks are BUILT: answers can include a verified map of LCDA GIS properties and geocoded landmarks — markers may only reference location ids returned by tools, the server resolves ids to coordinates after verification, and the browser renders Leaflet/OpenStreetMap. See `lib/answer/schema.mjs`, `lib/answer/verify.mjs`, `components/MapBlock.tsx`.)
5. Claim-level verification + "Verified" status
6. Exports (CSV, images, PDF) and admin/debugging views
7. GIS "Sites & Buildings" live property feed (Playwright)

---

## Deployment target

Standalone Next.js + SQLite, deployed to **Render** with a **persistent disk** mounted at `DATA_DIR` (the ephemeral Render filesystem cannot retain the dataset or chats across redeploys).
