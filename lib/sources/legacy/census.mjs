// LEGACY / DISABLED — not part of the active system (CLAUDE.md legacy rule).
// This ACS adapter is no longer wired into the resolver: METRICS routes no metric to
// "census", and every concept it covers (B19013 income, B25077 home value, B01003
// population, …) is now discovered at query time by lib/sources/census-catalog.mjs.
// Kept for reference only; if ever reactivated, re-test it against the current schema
// and the catalog path first.
//
// Census ACS 5-year adapter. Authoritative for demographics, income, housing.
//
// Adapter contract (shared by every source):
//   id: string                       canonical source id
//   name: string                     human-readable source name
//   supports(metric): boolean        can this source provide the metric?
//   fetchMetric(metric, {log}):      Promise<SourceValue | null>
// Returning null (not throwing) means "I can't provide this" so the resolver
// cleanly falls through to the next source.

import { fetchText } from "../../../scraper/lib/http.mjs"; // paths are relative to lib/sources/legacy/
import { LIBERTY } from "../geo.mjs";

const VARS = {
  median_household_income: "B19013_001E",
  per_capita_income: "B19301_001E",
  median_home_value: "B25077_001E",
  population: "B01003_001E",
};

// Try the most recent ACS 5-year vintage first, fall back to older.
const YEARS = [2023, 2022, 2021];

export const census = {
  id: "census",
  name: "US Census Bureau",
  supports: (m) => m in VARS,
  async fetchMetric(metric, { log, geo = LIBERTY } = {}) {
    const variable = VARS[metric];
    if (!variable) return null;
    const key = process.env.CENSUS_API_KEY;
    if (!key) {
      log?.warn("census: CENSUS_API_KEY not set — cannot query Census.");
      return null;
    }
    for (const year of YEARS) {
      const url = `https://api.census.gov/data/${year}/acs/acs5?get=NAME,${variable}&for=county:${geo.countyFips}&in=state:${geo.stateFips}&key=${key}`;
      const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
      if (!r.ok) continue;
      if (/Missing Key|valid <em>key/i.test(r.text)) {
        log?.warn("census: API rejected the key as missing/invalid.");
        return null;
      }
      let rows;
      try {
        rows = JSON.parse(r.text);
      } catch {
        continue;
      }
      const val = Number(rows?.[1]?.[1]);
      // ACS encodes suppressed/unavailable values as large negatives.
      if (!Number.isFinite(val) || val < 0) continue;
      return {
        value: val,
        unit: metric === "population" ? "people" : "$",
        source: "census",
        source_name: `US Census Bureau, ACS 5-year ${year}`,
        source_url: "https://data.census.gov/",
        as_of: String(year),
      };
    }
    return null;
  },
};
