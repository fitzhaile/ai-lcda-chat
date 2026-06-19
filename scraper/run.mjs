// Operator entry point for the comegrow.global scraper.
//
// Safe by default: a dry run scrapes the site and reports what WOULD change, but
// writes nothing. Use --apply to commit (with an automatic backup first). Manual
// operator corrections in overrides.json are always reapplied on top and never
// silently overwritten. Every decision is logged in plain English.
//
//   node scraper/run.mjs [--apply] [--diff] [--limit=N] [--only=a,b] [--no-delay]

import { readFileSync, existsSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "./lib/log.mjs";
import { scrape } from "./scrape.mjs";
import { validateDataset } from "../lib/dataset/schema.mjs";

const DATA_DIR = process.env.DATA_DIR || "./data";
const DATASET_PATH = join(DATA_DIR, "dataset", "dataset.json");
const OVERRIDES_PATH = join(DATA_DIR, "dataset", "overrides.json");
const BACKUP_DIR = join(DATA_DIR, "backups");
const LOG_DIR = join(DATA_DIR, "logs");

function parseArgs(argv) {
  const args = { apply: false, diff: false, limit: undefined, only: [], delayMs: 400, help: false };
  for (const a of argv) {
    if (a === "--apply") args.apply = true;
    else if (a === "--diff") args.diff = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--no-delay") args.delayMs = 0;
    else if (a.startsWith("--limit=")) {
      const n = parseInt(a.split("=")[1], 10);
      if (Number.isInteger(n) && n > 0) args.limit = n;
      else console.warn(`[scrape] ignoring --limit "${a.split("=")[1]}" — not a positive integer; scraping with NO page limit.`);
    }
    else if (a.startsWith("--only=")) args.only = a.split("=")[1].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return args;
}

function printHelp() {
  console.log(`
comegrow.global scraper — builds the internal LCDA dataset (system of record).

Usage: node scraper/run.mjs [options]

  (no flags)      Dry run: scrape and report what would change. Writes nothing.
  --apply         Commit the new dataset to ${DATASET_PATH} (backs up the old one first).
  --diff          Show a detailed old-vs-new diff (works with or without --apply).
  --limit=N       Only fetch N pages (known data pages always included). For quick tests.
  --only=a,b      Run only selected extractors: parks, employers, indicators, contact.
  --no-delay      Skip the politeness delay between requests.
  --help          Show this help.

Data location is controlled by DATA_DIR (currently "${DATA_DIR}").
`);
}

function loadJson(path) {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { __error: err.message };
  }
}

// Reapply operator corrections on top of the freshly scraped data. Corrections
// are matched by id (parks), name (employers), or key (indicators). Anything that
// can't be matched is reported, not dropped, so the operator can fix it.
function applyOverrides(dataset, overrides, log) {
  if (!overrides) {
    log.info("No operator overrides file found — nothing to reapply.");
    return;
  }
  if (overrides.__error) {
    log.warn(`overrides.json could not be parsed (${overrides.__error}); skipping. No corrections applied.`);
    return;
  }
  log.step("Reapplying manual operator corrections from overrides.json…");

  const mergeInto = (record, partial, label) => {
    for (const [k, v] of Object.entries(partial)) {
      record[k] = v;
      log.change(`Operator correction: ${label}.${k} set to ${JSON.stringify(v)}`);
    }
    if (record.provenance) {
      record.provenance.note = `${record.provenance.note ?? ""} | Includes manual operator correction(s).`.replace(/^ \| /, "");
    }
  };

  const sections = [
    ["parks", "id", overrides.parks],
    ["employers", "name", overrides.employers],
    ["indicators", "key", overrides.indicators],
  ];
  for (const [section, idField, map] of sections) {
    if (!map) continue;
    for (const [id, partial] of Object.entries(map)) {
      const rec = (dataset[section] || []).find((r) => r[idField] === id);
      if (rec) mergeInto(rec, partial, `${section}[${id}]`);
      else log.warn(`Operator correction for ${section}[${id}] could not be matched to a record (left in overrides.json for review).`);
    }
  }
  if (overrides.contact && dataset.contact) {
    mergeInto(dataset.contact, overrides.contact, "contact");
  }
}

function sanityChecks(dataset, log) {
  log.step("Sanity checks against known values…");
  const parks = dataset.parks || [];
  if (parks.length === 5) log.ok(`Parks: found 5 (expected 5).`);
  else log.warn(`Parks: found ${parks.length} (expected 5). The parks page layout may have changed.`);

  const noCoords = parks.filter((p) => !p.coordinates).map((p) => p.name);
  if (noCoords.length) log.warn(`Parks missing coordinates: ${noCoords.join(", ")}.`);

  const employers = dataset.employers || [];
  if (employers.length >= 15) log.ok(`Employers: found ${employers.length} (expected ~18).`);
  else log.warn(`Employers: found ${employers.length} (expected ~18). The major-industries layout may have changed.`);

  const mhi = (dataset.indicators || []).find((i) => i.key === "median_household_income");
  if (!mhi) log.warn("Indicator median_household_income not found — cost-of-living page may have changed.");
  else if (mhi.measure.value === 50617) log.ok("Indicator median_household_income = $50,617 (matches known value).");
  else log.warn(`Indicator median_household_income = ${mhi.measure.raw} — drifted from the known $50,617. Verify the site changed.`);

  const gdp = (dataset.indicators || []).find((i) => i.key === "gross_domestic_product");
  if (gdp) log.ok(`Indicator gross_domestic_product = ${gdp.measure.raw}.`);
  else log.warn("Indicator gross_domestic_product not found.");
}

function summarizeList(label, items, log) {
  if (items.length) log.info(`  ${label}: ${items.slice(0, 8).join(", ")}${items.length > 8 ? ` …(+${items.length - 8})` : ""}`);
}

function diffDatasets(oldD, newD, log) {
  log.step("Diff vs. current dataset:");
  if (!oldD) {
    log.info("  No existing dataset — this would be the first one written.");
    return;
  }
  if (oldD.__error) {
    log.warn(`  Existing dataset could not be read (${oldD.__error}); skipping diff.`);
    return;
  }

  const byKey = (arr, k) => new Map((arr || []).map((x) => [x[k], x]));

  const diffCollection = (name, key) => {
    const a = byKey(oldD[name], key);
    const b = byKey(newD[name], key);
    const added = [...b.keys()].filter((k) => !a.has(k));
    const removed = [...a.keys()].filter((k) => !b.has(k));
    const changed = [...b.keys()].filter((k) => a.has(k) && JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k)));
    log.info(`  ${name}: ${b.size} now (was ${a.size}) — +${added.length} / -${removed.length} / ~${changed.length} changed`);
    summarizeList("added", added, log);
    summarizeList("removed", removed, log);
    summarizeList("changed", changed, log);
  };

  // documents change-detection uses content hashes.
  const aDocs = byKey(oldD.documents, "url");
  const bDocs = byKey(newD.documents, "url");
  const docAdded = [...bDocs.keys()].filter((u) => !aDocs.has(u));
  const docRemoved = [...aDocs.keys()].filter((u) => !bDocs.has(u));
  const docChanged = [...bDocs.keys()].filter((u) => aDocs.has(u) && aDocs.get(u).content_hash !== bDocs.get(u).content_hash);
  log.info(`  documents: ${bDocs.size} now (was ${aDocs.size}) — +${docAdded.length} / -${docRemoved.length} / ~${docChanged.length} content-changed`);

  diffCollection("parks", "id");
  diffCollection("employers", "name");
  diffCollection("indicators", "key");
}

function ts() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) return printHelp();

  const log = createLogger();
  log.info(`Scraper starting — mode: ${args.apply ? "APPLY (will write)" : "DRY RUN (no writes)"}.`);
  log.info(`Data directory: ${DATA_DIR}`);
  if (args.only.length) log.info(`Restricting extractors to: ${args.only.join(", ")}`);
  log.blank();

  const { dataset, stats } = await scrape({
    log,
    limit: args.limit,
    delayMs: args.delayMs,
    only: args.only,
  });

  log.blank();
  log.info(`Fetched ${stats.fetched} pages, ${stats.failed} failed, ${stats.documents} documents stored.`);
  for (const [section, n] of Object.entries(stats.parsed)) log.info(`Extracted ${n} ${section}.`);

  if (!dataset) {
    log.error("Scrape produced no dataset. Nothing to validate or write.");
    process.exitCode = 1;
    return;
  }

  // Reapply operator corrections, THEN validate the merged result.
  log.blank();
  applyOverrides(dataset, loadJson(OVERRIDES_PATH), log);

  log.blank();
  log.step("Validating dataset against the schema (high-confidence gate)…");
  const { ok, errors } = validateDataset(dataset);
  if (!ok) {
    log.error(`Dataset FAILED validation — refusing to write. ${errors.length} problem(s):`);
    for (const e of errors.slice(0, 25)) log.error(`  - ${e}`);
    process.exitCode = 1;
  } else {
    log.ok("Dataset is valid.");
  }

  log.blank();
  sanityChecks(dataset, log);

  log.blank();
  const existing = loadJson(DATASET_PATH);
  if (args.diff || !args.apply) diffDatasets(existing, dataset, log);

  log.blank();
  if (!ok) {
    log.error("Stopping: validation failed, so nothing was written. Fix the issue and re-run.");
  } else if (args.apply) {
    mkdirSync(join(DATA_DIR, "dataset"), { recursive: true });
    mkdirSync(BACKUP_DIR, { recursive: true });
    if (existsSync(DATASET_PATH)) {
      const backup = join(BACKUP_DIR, `dataset-${ts()}.json`);
      copyFileSync(DATASET_PATH, backup);
      log.ok(`Backed up previous dataset to ${backup}`);
    } else {
      log.info("No previous dataset to back up (first write).");
    }
    writeFileSync(DATASET_PATH, JSON.stringify(dataset, null, 2), "utf8");
    log.ok(`Wrote dataset to ${DATASET_PATH} (${dataset.documents.length} documents, ${dataset.parks.length} parks, ${dataset.employers.length} employers, ${dataset.indicators.length} indicators).`);
    const logPath = log.saveTo(join(LOG_DIR, `scrape-${ts()}.log`));
    log.ok(`Saved run log to ${logPath}`);
  } else {
    log.info("DRY RUN complete — nothing was written. Re-run with --apply to commit the dataset.");
  }
}

main().catch((err) => {
  console.error("Scraper crashed:", err);
  process.exitCode = 1;
});
