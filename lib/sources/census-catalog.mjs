// Catalog-driven Census ACS access.
//
// Instead of a hand-maintained list of metrics, we load Census's OWN published
// variable catalog (the detailed B-tables and the data-profile DP-tables) and
// SEARCH it at query time. The vocabulary is therefore Census's — kept current by
// Census — not an enum we grow by hand. The agent searches for a concept, picks
// the right variable (and says which one), and we fetch it.
//
// Two ACS datasets are merged, because they answer different shapes of question:
//   • detailed tables (acs5)          → medians, totals, counts  (e.g. B19013_001E median household income)
//   • data profiles (acs5/profile)    → many pre-computed PERCENTS (e.g. DP03_0128PE % below poverty)
// Each catalog entry remembers which dataset path it came from so fetch hits the
// right endpoint.

import { fetchText } from "../../scraper/lib/http.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { resolveCounty } from "./geo.mjs";

export const ACS_YEAR = 2023; // ACS 5-year vintage for both the catalog and the data
const DATA_DIR = process.env.DATA_DIR || "./data";
const CATALOG_PATH = join(DATA_DIR, "cache", `census-acs5-${ACS_YEAR}-catalog.json`);

// dataset path on the API → human label for provenance
const DATASETS = {
  acs5: "ACS 5-year detailed tables",
  "acs5/profile": "ACS 5-year data profiles",
};

let _catalog = null; // { [variable]: { label, concept, group, dataset } }

function cleanLabel(label) {
  // ACS labels are hierarchical: "Estimate!!Total:!!Median household income...".
  return String(label)
    .replace(/!!/g, " ")
    .replace(/\bEstimate\b/gi, "")
    .replace(/\s*:\s*/g, ": ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchOneCatalog(datasetPath, { log }) {
  const url = `https://api.census.gov/data/${ACS_YEAR}/acs/${datasetPath}/variables.json`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 60000 });
  if (!r.ok) {
    log?.warn(`census-catalog: could not download ${datasetPath} variables (${r.error || "HTTP " + r.status}).`);
    return {};
  }
  let j;
  try {
    j = JSON.parse(r.text);
  } catch {
    log?.warn(`census-catalog: ${datasetPath} catalog was not valid JSON.`);
    return {};
  }
  const out = {};
  for (const [name, meta] of Object.entries(j.variables || {})) {
    if (!/E$/.test(name)) continue; // estimates only (…E / …PE); skip margins (…M) & annotations
    if (/PR_/.test(name)) continue; // skip Puerto Rico profile variants (e.g. DP02PR_…) — wrong geography for GA
    if (!meta || !meta.label || meta.predicateOnly) continue;
    out[name] = {
      label: cleanLabel(meta.label),
      concept: meta.concept || "",
      group: meta.group || name.split("_")[0],
      dataset: datasetPath,
    };
  }
  return out;
}

// Load (and cache) the merged ACS variable catalog. Never throws — returns {} if
// Census is unreachable, so search degrades to "no match" rather than a crash.
export async function loadCatalog({ log } = {}) {
  if (_catalog) return _catalog;
  if (existsSync(CATALOG_PATH)) {
    try {
      _catalog = JSON.parse(readFileSync(CATALOG_PATH, "utf8"));
      return _catalog;
    } catch {
      /* fall through and refetch */
    }
  }
  log?.info(`census-catalog: downloading the ACS ${ACS_YEAR} variable catalog (one-time, a few MB)…`);
  const merged = {};
  for (const ds of Object.keys(DATASETS)) Object.assign(merged, await fetchOneCatalog(ds, { log }));
  _catalog = merged;
  try {
    mkdirSync(dirname(CATALOG_PATH), { recursive: true });
    writeFileSync(CATALOG_PATH, JSON.stringify(merged), "utf8");
    log?.info(`census-catalog: cached ${Object.keys(merged).length} ACS estimate variables (detailed + profile).`);
  } catch (e) {
    log?.warn(`census-catalog: fetched catalog but could not cache it (${e.message}); will refetch next run.`);
  }
  return _catalog;
}

const STOP = new Set(["the", "a", "an", "of", "in", "for", "and", "to", "by", "is", "are", "what", "whats", "how", "does", "do", "county", "counties", "me", "with", "on", "at"]);

function tokenize(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && !STOP.has(t));
}

/**
 * Search the ACS catalog for a concept. Returns the best-matching variables for
 * the agent to choose from — it does NOT fetch values.
 * @returns {Promise<{variable, label, concept, dataset}[]>}
 */
export async function searchCensusVariables(query, { limit = 8, log } = {}) {
  const cat = await loadCatalog({ log });
  const qTokens = tokenize(query);
  if (!qTokens.length) return [];
  const scored = [];
  for (const [variable, m] of Object.entries(cat)) {
    // Score label matches higher than concept matches: the canonical variable for
    // a concept names it in its LABEL ("Median household income in the past 12
    // months"), whereas a cross-tab's grand total has a useless label ("Total:")
    // and only matches via its concept. Weighting the label avoids picking the
    // "Total:" member of an unrelated table.
    const labelNorm = tokenize(m.label).join(" ");
    const conceptNorm = tokenize(m.concept).join(" ");
    const labelTokens = new Set(labelNorm.split(" ").filter(Boolean));
    const conceptTokens = new Set(conceptNorm.split(" ").filter(Boolean));
    const labelHits = qTokens.filter((t) => labelTokens.has(t)).length;
    const conceptHits = qTokens.filter((t) => conceptTokens.has(t)).length;
    if (!labelHits && !conceptHits) continue;
    const qPhrase = qTokens.join(" ");
    let score = labelHits * 2 + conceptHits;
    if (labelHits === qTokens.length) score += 3; // whole query present in the label
    else if (conceptHits === qTokens.length) score += 1; // whole query only in the concept
    if (labelNorm.includes(qPhrase)) score += 4; // contiguous phrase in the label — strongest signal
    else if (conceptNorm.includes(qPhrase)) score += 2; // contiguous phrase in the concept
    if (/_001E$/.test(variable)) score += 0.5; // base/total estimate of its table
    score -= conceptNorm.length / 500; // tiebreak: prefer the simpler/overall variable over subgroup iterations
    scored.push({ variable, label: m.label, concept: m.concept, dataset: m.dataset, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ score, ...r }) => r);
}

function unitFor(label, concept) {
  const t = `${concept} ${label}`.toLowerCase();
  if (/\bpercent|\brate\b|%/.test(t)) return "%";
  if (/dollars|income|earnings|\bvalue\b|\brent\b|\bwage/.test(t)) return "$";
  if (/median age|\byears\b/.test(t)) return "years";
  return ""; // a count of people/households/units — let the agent label it
}

/**
 * Fetch one or more ACS variables for one or more counties. County names are
 * resolved to FIPS via geo.mjs. Returns one entry per county with the per-variable
 * values (or a clear unavailable reason). Does NOT ground — the tool layer does.
 * @returns {Promise<{county, available?:boolean, reason?:string, values?:{variable,label,value,unit,dataset}[]}[]>}
 */
export async function fetchCensusVariables(variables, countyNames, { log } = {}) {
  const key = process.env.CENSUS_API_KEY;
  if (!key) {
    log?.warn("census-catalog: CENSUS_API_KEY not set — cannot fetch ACS values.");
    return (countyNames?.length ? countyNames : ["Liberty"]).map((c) => ({ county: c, available: false, reason: "CENSUS_API_KEY not set." }));
  }
  const cat = await loadCatalog({ log });
  const vars = (Array.isArray(variables) ? variables : [variables]).filter(Boolean);
  const names = countyNames?.length ? countyNames : ["Liberty"];

  // Group requested variables by their dataset path (detailed vs profile).
  const byDataset = {};
  for (const v of vars) {
    const ds = cat[v]?.dataset || "acs5";
    (byDataset[ds] ||= []).push(v);
  }

  const out = [];
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) {
      out.push({ county: name, available: false, reason: rc.reason });
      continue;
    }
    const geo = rc.geo;
    const values = [];
    for (const [ds, dsVars] of Object.entries(byDataset)) {
      const get = ["NAME", ...dsVars].join(",");
      const url = `https://api.census.gov/data/${ACS_YEAR}/acs/${ds}?get=${get}&for=county:${geo.countyFips}&in=state:${geo.stateFips}&key=${key}`;
      const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
      if (!r.ok || /Missing Key|valid <em>key/i.test(r.text)) {
        log?.warn(`census-catalog: ${geo.name} ${ds} fetch failed (${r.ok ? "key rejected" : r.error || "HTTP " + r.status}).`);
        continue;
      }
      let rows;
      try {
        rows = JSON.parse(r.text);
      } catch {
        continue;
      }
      const header = rows[0];
      const row = rows[1];
      if (!row) continue;
      for (const v of dsVars) {
        const idx = header.indexOf(v);
        const num = idx >= 0 ? Number(row[idx]) : NaN;
        const meta = cat[v] || { label: v, concept: "", dataset: ds };
        if (!Number.isFinite(num) || num <= -1e6) continue; // ACS suppresses with large negatives
        values.push({ variable: v, label: meta.label, value: num, unit: unitFor(meta.label, meta.concept), dataset: ds });
      }
    }
    if (values.length) out.push({ county: geo.name, values });
    else out.push({ county: geo.name, available: false, reason: "ACS returned no usable value for the requested variable(s)." });
  }
  return out;
}

export function datasetLabel(ds) {
  return DATASETS[ds] || ds;
}

// ---- Time series across ACS vintages ----------------------------------------

const _acs1Avail = new Map(); // `${fips}:${year}` -> boolean (cached per process)

// Does this county publish ACS 1-year estimates for `year`? 1-year is only
// released for populations >= 65,000, so small counties have only 5-year. A
// 1-year series is a TRUE non-overlapping series; 5-year vintages overlap.
export async function hasAcs1(geo, { year = ACS_YEAR, log } = {}) {
  const k = `${geo.fips}:${year}`;
  if (_acs1Avail.has(k)) return _acs1Avail.get(k);
  const key = process.env.CENSUS_API_KEY;
  if (!key) return false;
  const url = `https://api.census.gov/data/${year}/acs/acs1?get=NAME&for=county:${geo.countyFips}&in=state:${geo.stateFips}&key=${key}`;
  const r = await fetchText(url, { log, retries: 1, timeoutMs: 15000 });
  let ok = false;
  if (r.ok && r.text && r.text.trim().startsWith("[")) {
    try { ok = JSON.parse(r.text).length > 1; } catch { ok = false; }
  }
  _acs1Avail.set(k, ok);
  return ok;
}

/**
 * Fetch one ACS variable as a year-by-year series for one or more counties.
 * product "auto" picks 1-year (true series) when EVERY county has it, else 5-year
 * (overlapping, to keep counties comparable). Verifies the variable exists each
 * vintage — a missing year is recorded as a gap (a discontinuity, e.g. the 2017
 * table break or the un-released 2020 1-year), never silently skipped.
 * @returns {Promise<{variable,product,startYear,endYear,overlapping,series:Record<string,{year,value}[]>,gaps:number[],unresolved:object[],note:string}>}
 */
export async function fetchCensusSeries(variable, countyNames, { product = "auto", startYear = ACS_YEAR - 9, endYear = ACS_YEAR, log } = {}) {
  const key = process.env.CENSUS_API_KEY;
  if (!key) return { error: "CENSUS_API_KEY not set — cannot fetch an ACS series." };

  const names = countyNames?.length ? countyNames : ["Liberty"];
  const geos = [];
  for (const n of names) {
    const rc = await resolveCounty(n, { log });
    geos.push(rc.ok ? rc.geo : { unresolved: n, reason: rc.reason });
  }
  const valid = geos.filter((g) => !g.unresolved);
  if (!valid.length) return { error: "No requested county could be resolved.", unresolved: geos };

  // Default to 5-year: it's complete for every county and every year (the primary
  // ask). 1-year is a TRUE non-overlapping series but only exists for larger areas
  // and is gappy for borderline ones — Liberty straddles the 65k cutoff, so its
  // 1-year has holes (2017–20), and the 2020 1-year was never released for anyone.
  // So 1-year is opt-in via product:"acs1"; the result reports the gaps.
  const chosen = product === "acs1" ? "acs1" : "acs5";
  const overlapping = chosen === "acs5";
  log?.info(`census series: ${variable} for ${valid.map((g) => g.name).join(", ")} via ${chosen === "acs1" ? "1-year (true annual series)" : "5-year (overlapping rolling estimates)"}, ${startYear}–${endYear}.`);

  const fipsList = valid.map((g) => g.countyFips).join(",");
  const stateFips = valid[0].stateFips;
  const series = {};
  const gaps = [];
  for (let y = startYear; y <= endYear; y++) {
    const url = `https://api.census.gov/data/${y}/acs/${chosen}?get=NAME,${variable}&for=county:${fipsList}&in=state:${stateFips}&key=${key}`;
    const r = await fetchText(url, { log, retries: 1, timeoutMs: 20000 });
    if (!r.ok || !r.text.trim().startsWith("[")) { gaps.push(y); continue; }
    let rows;
    try { rows = JSON.parse(r.text); } catch { gaps.push(y); continue; }
    const header = rows[0];
    const vi = header.indexOf(variable);
    const ci = header.indexOf("county");
    if (vi < 0) { gaps.push(y); continue; } // variable absent this vintage → discontinuity
    let gotAny = false;
    for (const row of rows.slice(1)) {
      const num = Number(row[vi]);
      if (!Number.isFinite(num) || num <= -1e6) continue;
      const g = valid.find((v) => v.countyFips === row[ci]);
      const cname = g ? g.name : row[ci];
      (series[cname] ||= []).push({ year: y, value: num });
      gotAny = true;
    }
    if (!gotAny) gaps.push(y);
  }

  const note = overlapping
    ? "5-year ROLLING estimates: consecutive years overlap (each covers a 5-year window), so year-over-year change is NOT statistically independent — label the series as overlapping 5-year estimates."
    : "1-year estimates: a true non-overlapping annual series.";
  const cat = await loadCatalog({ log });
  const meta = cat[variable];
  return {
    variable,
    label: meta?.label || variable,
    unit: meta ? unitFor(meta.label, meta.concept) : "",
    product: chosen,
    startYear,
    endYear,
    overlapping,
    series,
    gaps,
    unresolved: geos.filter((g) => g.unresolved),
    note,
  };
}
