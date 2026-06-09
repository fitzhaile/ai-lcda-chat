// Geographic identifiers for Liberty County, Georgia (the home county) plus a
// resolver that turns any Georgia county NAME into the same shape, so the source
// adapters can address other counties for comparisons.
//
// County FIPS codes are NOT hand-typed: the full Georgia roster is fetched from
// the Census API (the authoritative source) and cached on disk, so "Chatham"
// resolves to 13051 because Census says so — not because someone remembered it.

import { fetchText } from "../../scraper/lib/http.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

// USPS postal codes by state FIPS (only the states we address; extend as needed).
const STATE_USPS = { "13": "GA" };

export const LIBERTY = {
  name: "Liberty County, Georgia",
  stateFips: "13", // Georgia
  stateUSPS: "GA",
  countyFips: "179", // Liberty County
  fips: "13179", // combined state+county
  beaGeoFips: "13179", // BEA Regional GeoFips
};

// Build a geo object (same shape as LIBERTY) for any county from its FIPS parts.
export function countyGeo(stateFips, countyFips, name) {
  const sf = String(stateFips).padStart(2, "0");
  const cf = String(countyFips).padStart(3, "0");
  return {
    name,
    stateFips: sf,
    stateUSPS: STATE_USPS[sf] || sf,
    countyFips: cf,
    fips: `${sf}${cf}`,
    beaGeoFips: `${sf}${cf}`,
  };
}

const CACHE_PATH = join(process.env.DATA_DIR || "./data", "cache", "ga-counties.json");
let _roster = null; // [{ name, stateFips, countyFips }] — cached in memory for the process

function loadCachedRoster() {
  if (_roster) return _roster;
  if (existsSync(CACHE_PATH)) {
    try {
      _roster = JSON.parse(readFileSync(CACHE_PATH, "utf8"));
      return _roster;
    } catch {
      /* fall through and refetch */
    }
  }
  return null;
}

// Fetch the full Georgia county roster from Census (NAME + FIPS) and cache it.
// Returns [] (never throws) if Census is unreachable, so name resolution degrades
// to a clear "couldn't resolve" rather than a crash.
export async function gaCountyRoster({ log } = {}) {
  const cached = loadCachedRoster();
  if (cached) return cached;

  const key = process.env.CENSUS_API_KEY;
  if (!key) {
    log?.warn("geo: CENSUS_API_KEY not set — cannot fetch the Georgia county roster for name resolution.");
    return [];
  }
  const url = `https://api.census.gov/data/2023/acs/acs5?get=NAME&for=county:*&in=state:${LIBERTY.stateFips}&key=${key}`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
  if (!r.ok) {
    log?.warn(`geo: could not fetch the Georgia county roster (${r.error || "HTTP " + r.status}); county name resolution is unavailable until Census responds.`);
    return [];
  }
  let rows;
  try {
    rows = JSON.parse(r.text);
  } catch {
    log?.warn("geo: Census returned non-JSON for the county roster.");
    return [];
  }
  // rows[0] is the header ["NAME","state","county"]; the rest are counties.
  _roster = rows.slice(1).map(([name, stateFips, countyFips]) => ({ name, stateFips, countyFips }));
  try {
    mkdirSync(dirname(CACHE_PATH), { recursive: true });
    writeFileSync(CACHE_PATH, JSON.stringify(_roster, null, 2), "utf8");
    log?.info(`geo: cached ${_roster.length} Georgia counties for county-name resolution.`);
  } catch (e) {
    log?.warn(`geo: fetched the county roster but could not write its cache (${e.message}); will refetch next run.`);
  }
  return _roster;
}

// Normalize a county name for matching: lowercase; drop "county"/state/punctuation.
function norm(s) {
  return String(s)
    .toLowerCase()
    .replace(/,?\s*georgia\b/g, "")
    .replace(/\bcounty\b/g, "")
    .replace(/[^a-z\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolve a free-text Georgia county name to a geo object.
 * @returns {Promise<{ok:true, geo:object} | {ok:false, reason:string}>} — the
 *   reason is plain English so the tool/log can explain why a county was skipped.
 */
export async function resolveCounty(name, { log } = {}) {
  const wanted = norm(name);
  if (!wanted) return { ok: false, reason: "Empty county name." };
  // Home-county shortcut: resolves even if the roster can't be fetched.
  if (wanted === "liberty") return { ok: true, geo: LIBERTY };

  const roster = await gaCountyRoster({ log });
  if (!roster.length) {
    return { ok: false, reason: `County roster unavailable, cannot resolve "${name}".` };
  }
  const exact = roster.filter((c) => norm(c.name) === wanted);
  const matches = exact.length ? exact : roster.filter((c) => norm(c.name).startsWith(wanted));
  if (matches.length === 1) {
    const m = matches[0];
    return { ok: true, geo: countyGeo(m.stateFips, m.countyFips, m.name) };
  }
  if (matches.length > 1) {
    return { ok: false, reason: `"${name}" is ambiguous among: ${matches.map((m) => m.name).join(", ")}.` };
  }
  return { ok: false, reason: `No Georgia county matches "${name}".` };
}
