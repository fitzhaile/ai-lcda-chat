// BEA (Bureau of Economic Analysis) adapter. Authoritative for county GDP.
// Uses the Regional dataset, table CAGDP2 (GDP by county), LineCode 1
// ("All industry total").

import { fetchText } from "../../scraper/lib/http.mjs";
import { LIBERTY } from "./geo.mjs";

export const bea = {
  id: "bea",
  name: "US Bureau of Economic Analysis",
  supports: (m) => m === "gdp",
  async fetchMetric(metric, { log, geo = LIBERTY } = {}) {
    if (metric !== "gdp") return null;
    const key = process.env.BEA_API_KEY;
    if (!key) {
      log?.warn("bea: BEA_API_KEY not set — cannot query BEA.");
      return null;
    }
    // Year=ALL (not a hardcoded window) so the sort-desc/take-latest logic below
    // always returns BEA's newest published vintage instead of freezing at a fixed
    // year and drifting stale as new data is released.
    const url = `https://apps.bea.gov/api/data?&UserID=${key}&method=GetData&datasetname=Regional&TableName=CAGDP2&LineCode=1&GeoFips=${geo.beaGeoFips}&Year=ALL&ResultFormat=json`;
    const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
    if (!r.ok) return null;

    let j;
    try {
      j = JSON.parse(r.text);
    } catch {
      return null;
    }
    const results = j?.BEAAPI?.Results;
    const err = j?.BEAAPI?.Error || results?.Error;
    if (err) {
      log?.warn(`bea: API error — ${err?.APIErrorDescription || JSON.stringify(err)}`);
      return null;
    }
    const data = Array.isArray(results) ? results[0]?.Data : results?.Data;
    if (!data?.length) return null;

    const rows = data
      .filter((d) => /^\d/.test(String(d.DataValue).replace(/[, ]/g, "")))
      .sort((a, b) => Number(b.TimePeriod) - Number(a.TimePeriod));
    if (!rows.length) return null;

    const row = rows[0];
    const num = Number(String(row.DataValue).replace(/,/g, ""));
    const unit = String(row.CL_UNIT || "").toLowerCase();
    const mult = unit.includes("thousand") ? 1e3 : unit.includes("million") ? 1e6 : 1;
    const dollars = num * mult;

    // Guard against misreading the unit: refuse a value outside a sane county range.
    if (dollars < 0.3e9 || dollars > 100e9) {
      log?.warn(`bea: GDP ${dollars} outside sane county range; rejecting rather than return a wrong number.`);
      return null;
    }
    return {
      value: dollars,
      unit: "$",
      source: "bea",
      source_name: `US BEA, county GDP (CAGDP2), ${row.TimePeriod}`,
      source_url: "https://www.bea.gov/data/gdp/gdp-county-metro-and-other-areas",
      as_of: String(row.TimePeriod),
    };
  },
};
