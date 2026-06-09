// FRED (Federal Reserve Bank of St. Louis) adapter — last-resort fallback.
// FRED mirrors many county series sourced from Census SAIPE and BLS LAUS, so it
// can supply a county figure when the primary source (Census/BLS) doesn't answer.
// Series IDs are BUILT per county from the FIPS, so any county works — not just
// the home county.

import { fetchText } from "../../scraper/lib/http.mjs";
import { LIBERTY } from "./geo.mjs";

// Which metrics FRED can mirror, and how to build the series id for a given county.
const SERIES_BUILDERS = {
  // Census SAIPE median household income, e.g. Liberty = MHIGA13179A052NCEN.
  median_household_income: (geo) => `MHI${geo.stateUSPS}${geo.fips}A052NCEN`,
  // BLS LAUS annual unemployment rate, e.g. Liberty = LAUCN131790000000003A.
  unemployment_rate: (geo) => `LAUCN${geo.fips}0000000003A`,
};

export const fred = {
  id: "fred",
  name: "FRED (Federal Reserve Bank of St. Louis)",
  supports: (m) => m in SERIES_BUILDERS,
  async fetchMetric(metric, { log, geo = LIBERTY } = {}) {
    const build = SERIES_BUILDERS[metric];
    if (!build) return null;
    const series = build(geo);
    const key = process.env.FRED_API_KEY;
    if (!key) {
      log?.warn("fred: FRED_API_KEY not set.");
      return null;
    }
    const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${series}&api_key=${key}&file_type=json&sort_order=desc&limit=1`;
    const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
    if (!r.ok) {
      // A non-200 usually means the series id doesn't exist for this county.
      log?.warn(`fred: no series "${series}" for ${geo.name} (${metric}) — ${r.error || "HTTP " + r.status}.`);
      return null;
    }
    let j;
    try {
      j = JSON.parse(r.text);
    } catch {
      return null;
    }
    const obs = j?.observations?.[0];
    if (!obs || obs.value === "." || !/^-?\d/.test(obs.value)) return null;
    return {
      value: Number(obs.value),
      unit: metric === "unemployment_rate" ? "%" : "$",
      source: "fred",
      source_name: `FRED series ${series}`,
      source_url: `https://fred.stlouisfed.org/series/${series}`,
      as_of: obs.date,
    };
  },
};
