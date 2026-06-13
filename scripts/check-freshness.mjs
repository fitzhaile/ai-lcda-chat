// Deterministic freshness / drift check: compares the LIVE comegrow.global pages
// against the SCRAPED copy in the dataset, so "is our data still current?" is
// answered by code over the FULL text — never by eyeballing an excerpt.
//
// Why it's trustworthy: it re-extracts each live page through the SAME pipeline
// the scraper used (fetchText → H.extractMainText → H.trimFooter → H.sha1) and
// compares the result's hash to the doc's stored content_hash. Apples-to-apples;
// any difference is real drift, not boilerplate noise. When a page changed, it
// prints a sentence-level diff (what was added / removed) so an operator sees
// exactly what moved — and the fix is `npm run scrape:apply`.
//
// Coverage by default: checks EVERY scraped document. Pass URLs (or path
// fragments) as args to check a subset, e.g.:
//   node scripts/check-freshness.mjs                      # all pages
//   node scripts/check-freshness.mjs incentives workforce # just those
//
// Exit code: 0 if every checked page is current; 1 if ANY drifted or failed to
// fetch — so a scheduled job can use it as a drift alarm.

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fetchText, politeDelay } from "../scraper/lib/http.mjs";
import * as H from "../scraper/lib/html.mjs";
import { createLogger } from "../scraper/lib/log.mjs";

const log = createLogger();
const DATA_DIR = process.env.DATA_DIR || "./data";
const datasetPath = join(DATA_DIR, "dataset", "dataset.json");

if (!existsSync(datasetPath)) {
  log.error(`No dataset at ${datasetPath} — run the scraper first (npm run scrape:apply). Nothing to check.`);
  process.exit(1);
}

const docs = (JSON.parse(readFileSync(datasetPath, "utf8")).documents || []).filter((d) => d.url);
if (!docs.length) {
  log.error("The dataset has no documents corpus to check.");
  process.exit(1);
}

// Optional filter args: keep docs whose URL contains any given fragment.
const filters = process.argv.slice(2).map((s) => s.toLowerCase());
const targets = filters.length ? docs.filter((d) => filters.some((f) => d.url.toLowerCase().includes(f))) : docs;

if (!targets.length) {
  log.error(`No scraped document URL matched: ${filters.join(", ")}. Available example: ${docs[0].url}`);
  process.exit(1);
}

// Split readable text into normalized sentences for a set diff.
function sentences(text) {
  return (text || "")
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
}

log.step(`Checking ${targets.length} of ${docs.length} scraped page(s) against the live site (same extraction pipeline)…`);

let changed = 0;
let failed = 0;
let current = 0;

for (const doc of targets) {
  await politeDelay(500); // be polite to comegrow.global
  const res = await fetchText(doc.url, { log });
  if (!res.ok) {
    failed++;
    log.warn(`COULD NOT FETCH ${doc.url} — ${res.error}. Can't judge freshness for this page; check the URL or the site's availability.`);
    continue;
  }
  const $ = H.load(res.text);
  const liveText = H.trimFooter(H.extractMainText($));
  const liveHash = H.sha1(liveText);

  if (liveHash === doc.content_hash) {
    current++;
    log.ok(`current — ${doc.url} (live content matches the scrape exactly).`);
    continue;
  }

  changed++;
  const wasS = new Set(sentences(doc.text));
  const nowS = sentences(liveText);
  const nowSet = new Set(nowS);
  const added = nowS.filter((s) => !wasS.has(s));
  const removed = [...wasS].filter((s) => !nowSet.has(s));
  log.warn(`DRIFTED — ${doc.url}: the live page differs from the scrape (${doc.word_count} words scraped → ${H.wordCount(liveText)} live).`);
  const show = (label, arr) => {
    if (!arr.length) return;
    log.info(`  ${label} (${arr.length}):`);
    for (const s of arr.slice(0, 8)) log.info(`    • ${s.slice(0, 160)}${s.length > 160 ? "…" : ""}`);
    if (arr.length > 8) log.info(`    …and ${arr.length - 8} more.`);
  };
  show("on LIVE but not in our scrape", added);
  show("in our scrape but gone from LIVE", removed);
}

log.blank?.();
log.step(`Freshness summary: ${current} current, ${changed} drifted, ${failed} unfetchable, of ${targets.length} checked.`);
if (changed) log.warn(`${changed} page(s) drifted — refresh with: npm run scrape:apply (then re-seed/redeploy if needed).`);
else if (!failed) log.ok("Every checked page matches the live site — the scrape is current.");

process.exit(changed || failed ? 1 : 0);
