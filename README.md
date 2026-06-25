# LCDA AI Chat

An AI question-and-answer app for the **Liberty County Development Authority** (Liberty County, Georgia). Users ask plain-English questions and get data-backed answers as written explanations, charts, maps, and tables.

**Guiding principle: accuracy over speed and cost.** The app refuses rather than fabricates, shows where every value came from, and makes data freshness and verification status visible.

- **Sources of record (resolved policy):** external federal agencies (Census, BLS, BEA, EIA, HUD, …) lead for economic indicators and demographics; the internal LCDA dataset (scraped from [comegrow.global](https://comegrow.global/)) leads for LCDA-specific facts (sites, employers, incentives, logistics, contacts); LCDA's GIS is the system of record for property attributes. This split exists because a cross-check probe (`scripts/crosscheck-census.mjs`) found LCDA's uncited marketing figures drift 6–18% from agency values (June 2026 run: per-capita income −14.2%, median home value +6.2%, GDP −17.7%).
- **AI model:** Claude Opus 4.8 (set in `lib/ai/anthropic.mjs`; used server-side; live spend capped by `AI_BUDGET_USD`).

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
npm install            # first time
npm run scrape         # dry-run: scrape the site and show what would change
npm run scrape:diff    # dry-run with a detailed old-vs-new diff
npm run scrape:apply   # scrape and WRITE the dataset (with backup)
npm run audit          # verify the committed dataset matches the live source
npm run scrape:help    # all flags
```

Useful flags: `--limit=N` (only fetch N pages, for quick tests), `--only=parks,employers` (run selected extractors), `--no-delay` (skip politeness delay).

#### Verify accuracy (`npm run audit`)

An independent accuracy check — *not* a re-run of the scrapers. It re-fetches each record's source page and confirms **every stored value (park acreage, coordinates, employer headcounts, indicator values, staff, contact) appears verbatim in the live source**. It reports any value that has drifted from the source, and a clear summary like `116 value checks, ALL 116 passed`.

> The audit confirms *fidelity to the source*, not that the source itself is correct. The site's economic stats are uncited/undated; `scripts/crosscheck-census.mjs` (a re-runnable one-off probe, keyless) quantifies that drift against Census/BEA — and in the app itself, the agency tools simply outrank LCDA figures for economic indicators (see "Sources of record" above).

#### Where the data lives (`DATA_DIR`, default `./data`)

```
data/
  dataset/
    dataset.json     # the internal LCDA dataset (system of record)
    overrides.json   # manual operator corrections — reapplied on every scrape
  backups/           # timestamped dataset backups, written before each --apply
  logs/              # timestamped, human-readable scrape run logs
```

### The Q&A app (chat UI + tool-using answer engine)

The full app exists and runs (`npm run dev` locally; `render.yaml` + `DEPLOY.md` for production):

- **Chat UI** (`app/`, `components/`): streaming answers with a plain-English status trail (never raw tokens), sidebar history, read-only share pages at `/share/[shareId]`.
- **Agentic answer engine** (`lib/answer/agent.mjs`): the model decides which data tools to call — Census/ACS catalog search + fetch + time series (counties AND ZIP-code areas/ZCTAs), BLS QCEW & LAUS, BEA, EIA, HUD FMR, ESRI area estimates, the LCDA dataset (incl. GIS sites & buildings), full-text site search, county adjacency, and geocoding (US Census primary, Nominatim fallback). GDP and the unemployment rate fall back to FRED automatically when their primary agency API (BEA/BLS) is unavailable. Every number a tool returns gets a grounding id.
- **Verification gate** (`lib/answer/verify.mjs`): every number in an answer must be a claim bound to a tool-returned grounding value; map markers may only reference tool-registered locations, and choropleth areas may only reference tool-registered geographies shaded by verified claims (the server attaches coordinates/boundary geometry only after verification); titles, chart/table labels, series names, marker/area labels, and source notes are scanned for unbound figures. A failed answer is regenerated or refused — never silently corrected.
- **Renderers**: custom SVG charts (`lib/render/`, no chart framework) — bar/grouped bars, line/multi-line incl. dual-axis for exactly two units, pie/doughnut, scatter (two claims per point), radar, polar rose; shapes that can't be drawn honestly (3+ units, <3 radar axes) fall back to tables — plus tables, Leaflet/OpenStreetMap pin maps (`components/MapBlock.tsx`), and choropleths shaded inside authoritative Census TIGERweb boundaries (`components/ChoroplethBlock.tsx`). Charts and choropleth areas reveal their value on hover or tap.
- **Chart formatting & export** (`components/ChartExhibit.tsx`, `lib/export/chart-export.mjs`): a chart can be restyled in place — editable title, series colors, and title/legend/axis font sizes — with the custom look persisted per chart (`app/api/chart-style/route.ts`). Each chart exports to **CSV** (the verified, claim-bound values, so a spreadsheet can recompute on them) or **PNG** (the rendered chart, matching any custom styling). No charting or export dependency is used, and nothing is re-derived — exports reuse the values already drawn. Export is also available on read-only share pages.
- **Budget guard** (`lib/ai/anthropic.mjs`): persistent spend ledger (`data/ai-usage.json`) with per-call model attribution; refuses any call that could exceed `AI_BUDGET_USD`.
- **Tests**: `scripts/test-map-chain.mjs` (offline: map + choropleth verification, no model spend), `scripts/test-charts.mjs` (offline: chart renderer), `scripts/test-zcta.mjs` (ZIP/ZCTA geography against the real Census API), `scripts/test-map-e2e.mjs` (live end-to-end: GIS markers, geocoded pins, zip choropleth, multi-series trend), `scripts/eval-suite.mjs` (live regression suite), plus per-source probe scripts.
- **GIS property data**: curated snapshot built by `scripts/build-gis-properties.mjs` from a captured pull of LCDA's live GIS ("Properties" layer, TenantId 118), with provenance; re-runnable on the saved capture.

---

## Roadmap (planned — not yet built)

1. PDF export and admin/debugging views (chart CSV + PNG export already ship — see "Chart formatting & export" above)
2. Map radius/drive-time rings (map answer-blocks themselves are built — see above)
3. Automated GIS refresh — today's property data is a curated snapshot; a fresh capture of the live GIS is still a manual step
4. Additional agency sources (USDA, NOAA, and keyless ones) as needs arise

---

## Deployment target

Standalone Next.js + SQLite, deployed to **Render** with a **persistent disk** mounted at `DATA_DIR` (the ephemeral Render filesystem cannot retain the dataset or chats across redeploys).
