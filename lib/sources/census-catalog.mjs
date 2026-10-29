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

// The ACS 5-year vintage is DETECTED at runtime, never hardcoded: a 5-year vintage
// for year Y publishes ~December of Y+1, so a pinned year silently goes stale every
// December (this is exactly how the app shipped 2023 data after 2024 was released).
// ACS_FLOOR is the oldest vintage we accept and the offline fallback (the vintage the
// app originally shipped on); detection probes downward from the current year to it.
export const ACS_FLOOR = 2023;
const DATA_DIR = process.env.DATA_DIR || "./data";
const catalogPath = (year) => join(DATA_DIR, "cache", `census-acs5-${year}-catalog.json`);

let _acsYear = null; // memoized detected vintage (resolved once per process on success)
let _acsYearPromise = null;

// Does the ACS 5-year DATA endpoint carry this vintage? A tiny national probe (~50 B):
// a published vintage returns a JSON array; an unpublished one returns an error page.
async function acsVintageExists(year, key, { log }) {
  const url = `https://api.census.gov/data/${year}/acs/acs5?get=NAME&for=us:1${key ? `&key=${key}` : ""}`;
  const r = await fetchText(url, { log, retries: 1, timeoutMs: 15000 });
  return r.ok && r.text.trim().startsWith("[");
}

// Resolve (and memoize) the latest published ACS 5-year vintage. Probes newest-first
// from the current calendar year down to ACS_FLOOR; the first year with data wins, so
// the app picks up a new vintage automatically the December it releases. On a total
// Census outage it falls back to ACS_FLOOR — loudly, and WITHOUT memoizing — rather
// than guess a future year, so a later call re-detects once Census is reachable.
export async function resolveAcsYear({ log } = {}) {
  if (_acsYear) return _acsYear;
  if (!_acsYearPromise) {
    _acsYearPromise = (async () => {
      const key = process.env.CENSUS_API_KEY;
      const ceiling = new Date().getFullYear();
      for (let y = ceiling; y >= ACS_FLOOR; y--) {
        if (await acsVintageExists(y, key, { log })) {
          log?.info(`census-catalog: latest published ACS 5-year vintage is ${y} (probed newest-first from ${ceiling}). Using ${y} for all ACS data, catalog, and provenance.`);
          _acsYear = y; // memoize ONLY a confirmed vintage
          return y;
        }
        log?.info(`census-catalog: ACS 5-year ${y} not published yet — trying ${y - 1}.`);
      }
      log?.warn(`census-catalog: could not confirm any ACS 5-year vintage from ${ceiling} down to ${ACS_FLOOR} (Census unreachable?). Using ${ACS_FLOOR} for now and re-detecting on the next call.`);
      return ACS_FLOOR;
    })();
  }
  const y = await _acsYearPromise;
  if (!_acsYear) _acsYearPromise = null; // detection fell back — clear so the next call retries
  return y;
}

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

async function fetchOneCatalog(datasetPath, year, { log }) {
  const url = `https://api.census.gov/data/${year}/acs/${datasetPath}/variables.json`;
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
  const year = await resolveAcsYear({ log });
  const path = catalogPath(year);
  if (existsSync(path)) {
    try {
      _catalog = JSON.parse(readFileSync(path, "utf8"));
      return _catalog;
    } catch {
      /* fall through and refetch */
    }
  }
  log?.info(`census-catalog: downloading the ACS ${year} variable catalog (one-time, a few MB)…`);
  const merged = {};
  let anyFailed = false;
  for (const ds of Object.keys(DATASETS)) {
    const part = await fetchOneCatalog(ds, year, { log });
    if (!Object.keys(part).length) anyFailed = true;
    Object.assign(merged, part);
  }
  // NEVER memoize or persist an empty/partial catalog: a transient Census outage would
  // otherwise poison the on-disk cache, making every census_search return [] until the
  // file is manually deleted. On a TOTAL failure, return {} without memoizing so a later
  // call/run retries; on a PARTIAL one, use it for this run but skip the disk write so the
  // next start refetches the complete set.
  if (!Object.keys(merged).length) {
    log?.warn(`census-catalog: the ACS ${year} catalog download returned nothing (Census unreachable?). NOT caching — census_search stays empty until Census is reachable and the catalog refetches.`);
    return merged; // not memoized: _catalog stays null so a later call retries
  }
  _catalog = merged;
  if (anyFailed) {
    log?.warn(`census-catalog: one or more ACS ${year} datasets failed to download — using a PARTIAL catalog (${Object.keys(merged).length} vars) for this run and NOT caching it, so the next start refetches the complete set.`);
    return _catalog;
  }
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(merged), "utf8");
    log?.info(`census-catalog: cached ${Object.keys(merged).length} ACS estimate variables (detailed + profile) for ${year}.`);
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

// AUDIT-01 — curated canonical aliases. For a few high-traffic concepts the bare
// lexical ranking (below) surfaces the WRONG variable, because Census's canonical
// headline variable often has an uninformative label ("Total:") and loses to a
// cross-tab whose label happens to repeat the query words. Each entry pins the
// canonical variable so it is surfaced FIRST, ahead of — but without removing — the
// lexical candidates. Every `variables` code is asserted to exist in the live ACS
// catalog by scripts/test-census-catalog.mjs (run it after editing this list).
const CANONICAL_ALIASES = [
  { id: "total population", variables: ["B01003_001E"], triggers: [/\b(total )?population\b/],
    why: "B01003 is the full resident count; the lexical winner B25026 counts only people in occupied housing units, dropping group-quarters residents like on-base military." },
  { id: "median household income", variables: ["B19013_001E"], triggers: [/\bmedian household income\b/, /\bmedian income\b/, /\bhousehold income\b/],
    why: "Median income defaults to HOUSEHOLD (B19013); the lexical winner B06011 is individual income by place of birth." },
  { id: "per capita income", variables: ["B19301_001E"], triggers: [/\bper ?capita (money )?income\b/],
    why: "B19301 is Census per-capita MONEY income. (For BEA per-capita PERSONAL income, use bea_search.)" },
  { id: "median age", variables: ["B01002_001E"], triggers: [/\bmedian age\b/],
    why: "B01002 is the overall median age, not a sex-split or by-race iteration." },
  { id: "poverty rate", variables: ["DP03_0128PE"], triggers: [/\bpoverty (rate|level)\b/, /\bbelow poverty\b/, /\bpoverty\b/],
    why: "DP03_0128PE is the published PERCENT of all people below the poverty level; the lexical winner is age-banded poverty COUNTS." },
  { id: "median gross rent", variables: ["B25064_001E"], triggers: [/\bmedian (gross )?rent\b/, /\bgross rent\b/],
    why: "B25064 is median gross rent." },
  { id: "median home value", variables: ["B25077_001E"], triggers: [/\bmedian (home|house|property) value\b/],
    why: "B25077 is the median value of owner-occupied homes." },
];

// Normalize for phrase matching: lowercase, punctuation→space, collapse runs — but
// do NOT drop stopwords (we match whole phrases like "below poverty"). The leading/
// trailing spaces let \b-anchored triggers fire cleanly at the string ends.
function matchCanonicalAliases(query) {
  const q = " " + String(query).toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim() + " ";
  return CANONICAL_ALIASES.filter((a) => a.triggers.some((re) => re.test(q)));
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
  const lexical = scored.map(({ score, ...r }) => r);

  // AUDIT-01: consult the curated alias map and surface the canonical variable(s)
  // ahead of the lexical candidates (deduped), so a known-misranked concept lands
  // the right variable at #1 while the agent still sees the lexical alternatives.
  const aliases = matchCanonicalAliases(query);
  if (aliases.length) {
    const pinned = [];
    const seen = new Set();
    for (const a of aliases) {
      for (const v of a.variables) {
        if (seen.has(v)) continue;
        const m = cat[v];
        if (!m) {
          log?.warn(`census-catalog: curated alias "${a.id}" points at ${v}, which is absent from the ACS ${_acsYear || ACS_FLOOR} catalog — skipping that pin; lexical search still applies.`);
          continue;
        }
        seen.add(v);
        pinned.push({ variable: v, label: m.label, concept: m.concept, dataset: m.dataset });
        log?.info(`census-catalog: "${query}" matched curated alias "${a.id}" → surfacing canonical ${v} ("${m.label}") first. ${a.why}`);
      }
    }
    if (pinned.length) {
      const rest = lexical.filter((r) => !seen.has(r.variable));
      return [...pinned, ...rest].slice(0, limit);
    }
  }
  return lexical.slice(0, limit);
}

export function unitFor(label, concept) {
  const t = `${concept} ${label}`.toLowerCase();
  if (/\bminutes?\b/.test(t)) return "minutes"; // travel/commute time (e.g. "Mean travel time to work (minutes)")
  if (/\bpercent|%/.test(t)) return "%"; // matches "percent" and "percentage"
  // Most ACS "rate" variables are percents (unemployment/poverty/vacancy/participation),
  // but VITAL rates are per-1,000, not percents — don't mislabel those as %.
  if (/\brate\b/.test(t) && !/\b(birth|death|mortality|marriage|divorce|fertility)\b/.test(t)) return "%";
  if (/dollars|income|earnings|\bvalue\b|\brent\b|\bwage/.test(t)) return "$";
  if (/median age|\byears\b/.test(t)) return "years";
  return ""; // a count of people/households/units — let the agent label it
}

// One geography's values for the requested variables, dataset by dataset.
// `clauses` are tried in order (a ZCTA needs no `in=` on 2020+ vintages but an
// `in=state` form on older ones — we try the modern form first and say which won).
async function fetchValuesForClause(byDataset, cat, key, clauses, placeName, year, { log } = {}) {
  const values = [];
  for (const [ds, dsVars] of Object.entries(byDataset)) {
    const get = ["NAME", ...dsVars].join(",");
    let rows = null;
    for (const clause of clauses) {
      const url = `https://api.census.gov/data/${year}/acs/${ds}?get=${get}&${clause}&key=${key}`;
      const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
      if (!r.ok || /Missing Key|valid <em>key/i.test(r.text) || !r.text.trim().startsWith("[")) {
        if (clause !== clauses[clauses.length - 1]) log?.info(`census-catalog: ${placeName} ${ds} — geography form "${clause.split("&")[0]}" not accepted, trying the next form.`);
        else log?.warn(`census-catalog: ${placeName} ${ds} fetch failed (${r.ok ? "no usable response" : r.error || "HTTP " + r.status}).`);
        continue;
      }
      try { rows = JSON.parse(r.text); break; } catch { rows = null; }
    }
    if (!rows) continue;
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
  return values;
}

/**
 * Fetch one or more ACS variables for counties and/or ZIP codes (as ZCTAs).
 * County names resolve to FIPS via geo.mjs; ZIPs must be 5 digits and come back
 * as ZCTA (ZIP Code Tabulation Area) 5-year values — Census's approximation of
 * ZIP areas. Each entry carries `place` plus geo identity (geo_type, geoid) so
 * downstream layers (grounding, choropleth areas) know exactly what it covers.
 * Does NOT ground — the tool layer does.
 * @returns {Promise<{place, county?, zcta?, geo_type?, geoid?, available?:boolean, reason?:string, values?:{variable,label,value,unit,dataset}[]}[]>}
 */
export async function fetchCensusVariables(variables, countyNames, { zips, log } = {}) {
  const key = process.env.CENSUS_API_KEY;
  const wantZips = (zips || []).map(String);
  const wantCounties = countyNames?.length ? countyNames : wantZips.length ? [] : ["Liberty"];
  if (!key) {
    log?.warn("census-catalog: CENSUS_API_KEY not set — cannot fetch ACS values.");
    return [
      ...wantCounties.map((c) => ({ county: c, place: c, available: false, reason: "CENSUS_API_KEY not set." })),
      ...wantZips.map((z) => ({ zcta: z, place: `ZCTA ${z}`, available: false, reason: "CENSUS_API_KEY not set." })),
    ];
  }
  const cat = await loadCatalog({ log });
  const year = await resolveAcsYear({ log }); // the vintage loadCatalog resolved (memoized) — stamped on each result for provenance
  const vars = (Array.isArray(variables) ? variables : [variables]).filter(Boolean);

  // Group requested variables by their dataset path (detailed vs profile).
  const byDataset = {};
  for (const v of vars) {
    const ds = cat[v]?.dataset || "acs5";
    (byDataset[ds] ||= []).push(v);
  }

  const out = [];
  for (const name of wantCounties) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) {
      out.push({ county: name, place: name, available: false, reason: rc.reason });
      continue;
    }
    const geo = rc.geo;
    const values = await fetchValuesForClause(byDataset, cat, key, [`for=county:${geo.countyFips}&in=state:${geo.stateFips}`], geo.name, year, { log });
    if (values.length) out.push({ county: geo.name, place: geo.name, geo_type: "county", geoid: `${geo.stateFips}${geo.countyFips}`, vintage: year, values });
    else out.push({ county: geo.name, place: geo.name, available: false, reason: "ACS returned no usable value for the requested variable(s)." });
  }
  for (const z of wantZips) {
    if (!/^\d{5}$/.test(z)) {
      out.push({ zcta: z, place: `ZCTA ${z}`, available: false, reason: `"${z}" is not a 5-digit ZIP code.` });
      continue;
    }
    const values = await fetchValuesForClause(
      byDataset, cat, key,
      [`for=zip%20code%20tabulation%20area:${z}`, `for=zip%20code%20tabulation%20area:${z}&in=state:13`],
      `ZCTA ${z}`, year, { log },
    );
    if (values.length) out.push({ zcta: z, place: `ZCTA ${z}`, geo_type: "zcta", geoid: z, vintage: year, values });
    else out.push({ zcta: z, place: `ZCTA ${z}`, available: false, reason: `ACS has no ZCTA ${z} value for the requested variable(s) — the ZIP may not exist as a ZCTA (PO-box-only ZIPs don't), or the variable isn't published at ZIP level.` });
  }
  return out;
}

export function datasetLabel(ds) {
  return DATASETS[ds] || ds;
}

// ---- Time series across ACS vintages ----------------------------------------

/**
 * Fetch one ACS variable as a year-by-year series for one or more counties.
 * product defaults to "acs5" (5-year, OVERLAPPING — complete for every county/year);
 * pass product:"acs1" for a true non-overlapping annual series (large areas only, gappy
 * for borderline ones; ZIPs force 5-year). Verifies the variable exists each vintage —
 * a missing year is recorded as a gap (a discontinuity, e.g. the 2017 table break or the
 * un-released 2020 1-year), never silently skipped.
 * @returns {Promise<{variable,product,startYear,endYear,overlapping,series:Record<string,{year,value}[]>,gaps:number[],unresolved:object[],note:string}>}
 */
export async function fetchCensusSeries(variable, countyNames, { zips, product = "auto", startYear, endYear, log } = {}) {
  const key = process.env.CENSUS_API_KEY;
  if (!key) return { error: "CENSUS_API_KEY not set — cannot fetch an ACS series." };
  const latest = await resolveAcsYear({ log }); // default the series window to the latest published vintage
  if (!Number.isInteger(endYear)) endYear = latest;
  if (!Number.isInteger(startYear)) startYear = endYear - 9;

  const wantZips = (zips || []).map(String);
  const goodZips = wantZips.filter((z) => /^\d{5}$/.test(z));
  const names = countyNames?.length ? countyNames : goodZips.length ? [] : ["Liberty"];
  const geos = [];
  for (const n of names) {
    const rc = await resolveCounty(n, { log });
    geos.push(rc.ok ? rc.geo : { unresolved: n, reason: rc.reason });
  }
  for (const z of wantZips) if (!/^\d{5}$/.test(z)) geos.push({ unresolved: z, reason: `"${z}" is not a 5-digit ZIP code.` });
  const valid = geos.filter((g) => !g.unresolved);
  if (!valid.length && !goodZips.length) return { error: "No requested county or ZIP could be resolved.", unresolved: geos };

  // Default to 5-year: it's complete for every county and every year (the primary
  // ask). 1-year is a TRUE non-overlapping series but only exists for larger areas
  // and is gappy for borderline ones — Liberty straddles the 65k cutoff, so its
  // 1-year has holes (2017–20), and the 2020 1-year was never released for anyone.
  // So 1-year is opt-in via product:"acs1"; the result reports the gaps.
  // ZCTAs exist ONLY in 5-year — requesting acs1 with zips falls back to 5-year, loudly.
  let chosen = product === "acs1" ? "acs1" : "acs5";
  let zipForced5 = false;
  if (chosen === "acs1" && goodZips.length) {
    chosen = "acs5";
    zipForced5 = true;
    log?.warn("census series: ZCTAs (ZIPs) are published in ACS 5-year only — switching the whole series to 5-year so places stay comparable.");
  }
  const overlapping = chosen === "acs5";
  const placeList = [...valid.map((g) => g.name), ...goodZips.map((z) => `ZCTA ${z}`)];
  log?.info(`census series: ${variable} for ${placeList.join(", ")} via ${chosen === "acs1" ? "1-year (true annual series)" : "5-year (overlapping rolling estimates)"}, ${startYear}–${endYear}.`);

  const fipsList = valid.map((g) => g.countyFips).join(",");
  const stateFips = valid[0]?.stateFips;
  const series = {};
  const gaps = [];
  for (let y = startYear; y <= endYear; y++) {
    let gotAny = false;
    if (valid.length) {
      const url = `https://api.census.gov/data/${y}/acs/${chosen}?get=NAME,${variable}&for=county:${fipsList}&in=state:${stateFips}&key=${key}`;
      const r = await fetchText(url, { log, retries: 1, timeoutMs: 20000 });
      if (r.ok && r.text.trim().startsWith("[")) {
        try {
          const rows = JSON.parse(r.text);
          const header = rows[0];
          const vi = header.indexOf(variable);
          const ci = header.indexOf("county");
          if (vi >= 0) {
            for (const row of rows.slice(1)) {
              const num = Number(row[vi]);
              if (!Number.isFinite(num) || num <= -1e6) continue;
              const g = valid.find((v) => v.countyFips === row[ci]);
              (series[g ? g.name : row[ci]] ||= []).push({ year: y, value: num });
              gotAny = true;
            }
          }
        } catch { /* fall through to gap accounting */ }
      }
    }
    if (goodZips.length && chosen === "acs5") {
      // Modern vintages (2020+) treat ZCTAs as a national geography (no in= clause);
      // older vintages required in=state. Try modern first, then the older form.
      const zList = goodZips.join(",");
      const clauses = [`for=zip%20code%20tabulation%20area:${zList}`, `for=zip%20code%20tabulation%20area:${zList}&in=state:13`];
      for (const clause of clauses) {
        const r = await fetchText(`https://api.census.gov/data/${y}/acs/acs5?get=NAME,${variable}&${clause}&key=${key}`, { log, retries: 1, timeoutMs: 20000 });
        if (!r.ok || !r.text.trim().startsWith("[")) continue;
        try {
          const rows = JSON.parse(r.text);
          const header = rows[0];
          const vi = header.indexOf(variable);
          const zi = header.indexOf("zip code tabulation area");
          if (vi < 0 || zi < 0) continue;
          for (const row of rows.slice(1)) {
            const num = Number(row[vi]);
            if (!Number.isFinite(num) || num <= -1e6) continue;
            (series[`ZCTA ${row[zi]}`] ||= []).push({ year: y, value: num });
            gotAny = true;
          }
          break; // this clause form worked for this year
        } catch { /* try next clause */ }
      }
    }
    if (!gotAny) gaps.push(y);
  }

  const note =
    (overlapping
      ? "5-year ROLLING estimates: consecutive years overlap (each covers a 5-year window), so year-over-year change is NOT statistically independent — label the series as overlapping 5-year estimates."
      : "1-year estimates: a true non-overlapping annual series.") +
    (goodZips.length ? " ZIP-level values are ZCTAs (ZIP Code Tabulation Areas — Census's approximation of ZIP areas; 5-year only) — label them ZCTA." : "") +
    (zipForced5 ? " (acs1 was requested but ZIPs forced 5-year.)" : "");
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
