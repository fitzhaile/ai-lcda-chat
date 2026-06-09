// One-off accuracy probe (NOT yet the productionized source layer).
//
// Compares the LCDA site's uncited economic figures against the authoritative
// US Census ACS 5-year estimates for Liberty County, GA (FIPS state 13, county
// 179). Read-only, keyless. Prints a plain-English drift report so an operator
// can see how stale/off the marketing numbers are.
//
//   node scripts/crosscheck-census.mjs

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchText } from "../scraper/lib/http.mjs";
import { createLogger } from "../scraper/lib/log.mjs";

const DATA_DIR = process.env.DATA_DIR || "./data";
const log = createLogger();

// LCDA indicator key -> { label, ACS variable, note about comparability }
const MAP = [
  ["median_household_income", "Median household income", "B19013_001E", "directly comparable"],
  ["per_capita_income", "Per capita income", "B19301_001E", "directly comparable"],
  ["median_home_cost", "Median home value", "B25077_001E", "ACS = median value of owner-occupied homes; LCDA labels it 'cost'"],
];
const POP_VAR = "B01003_001E";

async function tryYear(year) {
  const vars = [...new Set(MAP.map((m) => m[2]).concat(POP_VAR))].join(",");
  const key = process.env.CENSUS_API_KEY ? `&key=${process.env.CENSUS_API_KEY}` : "";
  const url = `https://api.census.gov/data/${year}/acs/acs5?get=NAME,${vars}&for=county:179&in=state:13${key}`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
  if (!r.ok) return null;
  if (/Missing Key|valid <em>key/i.test(r.text)) return { needKey: true };
  try {
    const rows = JSON.parse(r.text);
    const header = rows[0];
    const row = rows[1];
    const obj = {};
    header.forEach((h, i) => (obj[h] = row[i]));
    return { year, obj };
  } catch {
    return null;
  }
}

// BEA county GDP (CAGDP2, "All industry total"), Liberty County GA = GeoFips 13179.
async function fetchBeaGdp() {
  const key = process.env.BEA_API_KEY;
  if (!key) {
    log.warn("BEA_API_KEY not set — skipping the GDP cross-check.");
    return null;
  }
  const url = `https://apps.bea.gov/api/data?&UserID=${key}&method=GetData&datasetname=Regional&TableName=CAGDP2&LineCode=1&GeoFips=13179&Year=2019,2020,2021,2022,2023&ResultFormat=json`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 20000 });
  if (!r.ok) {
    log.warn(`BEA request failed (${r.error}); skipping GDP.`);
    return null;
  }
  let j;
  try {
    j = JSON.parse(r.text);
  } catch {
    log.warn("BEA returned non-JSON; skipping GDP.");
    return null;
  }
  const results = j?.BEAAPI?.Results;
  const err = j?.BEAAPI?.Error || results?.Error;
  if (err) {
    log.warn(`BEA API error: ${err?.APIErrorDescription || JSON.stringify(err)}`);
    return null;
  }
  const data = Array.isArray(results) ? results[0]?.Data : results?.Data;
  if (!data?.length) {
    log.warn("BEA returned no GDP rows for Liberty County.");
    return null;
  }
  const rows = data
    .filter((d) => /^\d/.test(String(d.DataValue).replace(/[, ]/g, "")))
    .sort((a, b) => Number(b.TimePeriod) - Number(a.TimePeriod));
  if (!rows.length) {
    log.warn("BEA GDP value is non-numeric (possibly suppressed).");
    return null;
  }
  const row = rows[0];
  const num = Number(String(row.DataValue).replace(/,/g, ""));
  const unit = String(row.CL_UNIT || "").toLowerCase();
  const mult = unit.includes("thousand") ? 1e3 : unit.includes("million") ? 1e6 : 1;
  return { year: row.TimePeriod, dollars: num * mult, unitLabel: row.CL_UNIT };
}

function fmtUSD(n) {
  return "$" + Math.round(n).toLocaleString("en-US");
}

async function main() {
  const d = JSON.parse(readFileSync(join(DATA_DIR, "dataset", "dataset.json"), "utf8"));
  const lcda = new Map(d.indicators.map((i) => [i.key, i]));

  log.step("Cross-checking LCDA figures against US Census ACS (Liberty County, GA)…");
  if (!process.env.CENSUS_API_KEY) {
    log.warn("CENSUS_API_KEY is not set — the Census API now requires a free key.");
    log.info("Add it to .env (CENSUS_API_KEY=...), then re-run:  node --env-file=.env scripts/crosscheck-census.mjs");
    return;
  }
  let res = null;
  for (const y of [2023, 2022, 2021]) {
    res = await tryYear(y);
    if (res) break;
  }
  if (res?.needKey) {
    log.error("Census rejected the request as Missing/invalid Key. Check CENSUS_API_KEY in .env.");
    process.exitCode = 1;
    return;
  }
  if (!res) {
    log.error("Could not reach the Census ACS API (or the response format changed). The proper adapter + retry/fallback is the planned fix.");
    process.exitCode = 1;
    return;
  }

  const { year, obj } = res;
  log.ok(`Census source: ACS 5-year ${year}, ${obj.NAME}.`);
  log.blank();

  for (const [key, label, variable] of MAP) {
    const ind = lcda.get(key);
    if (!ind || ind.measure.value == null) {
      log.warn(`${label}: no comparable LCDA value in dataset; skipping.`);
      continue;
    }
    const lcdaVal = ind.measure.value;
    const censusVal = Number(obj[variable]);
    if (!Number.isFinite(censusVal) || censusVal < 0) {
      log.warn(`${label}: Census returned no usable value (${obj[variable]}).`);
      continue;
    }
    const pct = ((lcdaVal - censusVal) / censusVal) * 100;
    const dir = Math.abs(pct) < 3 ? "matches" : pct < 0 ? "UNDERSTATES" : "OVERSTATES";
    log.info(`${label}:`);
    log.info(`    LCDA (uncited): ${fmtUSD(lcdaVal)}   vs   Census ACS ${year}: ${fmtUSD(censusVal)}`);
    log[dir === "matches" ? "ok" : "warn"](
      `    → LCDA ${dir} the Census figure by ${Math.abs(pct).toFixed(1)}%`,
    );
  }

  // GDP via BEA.
  const bea = await fetchBeaGdp();
  const gdpInd = lcda.get("gross_domestic_product");
  if (bea && gdpInd?.measure.value) {
    const lcdaG = gdpInd.measure.value;
    if (bea.dollars < 0.3e9 || bea.dollars > 100e9) {
      // Refuse to compare against a number whose unit we may have misread.
      log.warn(`Gross domestic product: BEA returned ${fmtUSD(bea.dollars)} (${bea.unitLabel}, ${bea.year}) — that looks off for a county, so I'm not stating a comparison rather than risk a wrong number.`);
    } else {
      const pct = ((lcdaG - bea.dollars) / bea.dollars) * 100;
      const dir = Math.abs(pct) < 3 ? "matches" : pct < 0 ? "UNDERSTATES" : "OVERSTATES";
      log.info("Gross domestic product:");
      log.info(`    LCDA (uncited): ${fmtUSD(lcdaG)}   vs   BEA ${bea.year}: ${fmtUSD(bea.dollars)}`);
      log[dir === "matches" ? "ok" : "warn"](`    → LCDA ${dir} the BEA figure by ${Math.abs(pct).toFixed(1)}%`);
    }
  }

  const pop = Number(obj[POP_VAR]);
  if (Number.isFinite(pop)) {
    log.blank();
    log.info(`Context — Census ACS ${year} total population: ${pop.toLocaleString("en-US")} (LCDA dataset has no population indicator; external sources add this).`);
  }

  log.blank();
  log.info("Probe complete. Cost-of-living indices and the Fort Stewart figures aren't standard agency series, so they can't be cross-checked this way.");
  log.info("BLS/QCEW would ADD current unemployment & wages (the site states no unemployment rate to compare against).");
}

main().catch((err) => {
  console.error("Cross-check crashed:", err);
  process.exitCode = 1;
});
