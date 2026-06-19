// QCEW (BLS Quarterly Census of Employment and Wages) — county employment, wages,
// and establishment counts BY NAICS industry sector, from the QCEW Open Data API
// (CSV slices). This is the source for industry-sector questions ("manufacturing
// employment in Liberty County", "average weekly wage in transportation").
//
// The CSV carries industry CODES and ownership codes but no titles. NAICS 2-digit
// sector titles and QCEW ownership titles are stable classification standards, so
// a small built-in map is reliable; the agglvl-74 slice is exactly the 2-digit
// NAICS sectors. (Deeper NAICS drill-down would add BLS's full industry-titles
// file; sector level covers the common manufacturing/retail/health questions.)

import { fetchText } from "../../scraper/lib/http.mjs";
import { LIBERTY } from "./geo.mjs";

const SECTOR_TITLES = {
  "10": "Total, all industries",
  "11": "Agriculture, forestry, fishing & hunting",
  "21": "Mining, quarrying, oil & gas extraction",
  "22": "Utilities",
  "23": "Construction",
  "31-33": "Manufacturing",
  "42": "Wholesale trade",
  "44-45": "Retail trade",
  "48-49": "Transportation & warehousing",
  "51": "Information",
  "52": "Finance & insurance",
  "53": "Real estate & rental & leasing",
  "54": "Professional, scientific & technical services",
  "55": "Management of companies & enterprises",
  "56": "Administrative, support & waste management services",
  "61": "Educational services",
  "62": "Health care & social assistance",
  "71": "Arts, entertainment & recreation",
  "72": "Accommodation & food services",
  "81": "Other services (except public administration)",
  "92": "Public administration",
  "99": "Unclassified",
};
const OWNERSHIP_TITLES = { "0": "All ownerships", "1": "Federal government", "2": "State government", "3": "Local government", "5": "Private" };
export const sectorTitle = (code) => SECTOR_TITLES[code] || code;
export const ownershipTitle = (code) => OWNERSHIP_TITLES[code] || `ownership ${code}`;

function splitCsvLine(ln) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < ln.length; i++) {
    const c = ln[i];
    if (c === '"') {
      if (q && ln[i + 1] === '"') { cur += '"'; i++; } else q = !q;
    } else if (c === "," && !q) { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur);
  return out;
}
function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const header = splitCsvLine(lines[0]);
  return lines.slice(1).map((ln) => {
    const cells = splitCsvLine(ln);
    const o = {};
    header.forEach((h, i) => (o[h] = cells[i]));
    return o;
  });
}
const num = (s) => { const n = Number(String(s ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : null; };

// Raw fetch + parse of a county's annual QCEW slice.
export async function fetchQcewAnnual(geo = LIBERTY, year, { log } = {}) {
  const url = `https://data.bls.gov/cew/data/api/${year}/a/area/${geo.fips}.csv`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 30000 });
  if (!r.ok) return { ok: false, reason: `QCEW ${year} unavailable for ${geo.name} (${r.error || "HTTP " + r.status}).` };
  return { ok: true, records: parseCsv(r.text) };
}

// QCEW withholds a row's employment/wage figures for confidentiality by setting a
// non-empty disclosure_code (e.g. "N" = not disclosable) and encoding those measures
// as "0" in the CSV. Treat a suppressed measure as MISSING (null), never as a real
// zero — otherwise a "cannot disclose" becomes a hard 0 the verifier would pass
// through as fact. The establishment count is still disclosed, so it is kept.
const isSuppressed = (code) => String(code ?? "").trim() !== "";

function shape(x) {
  const suppressed = isSuppressed(x.disclosure_code);
  return {
    industry_code: x.industry_code,
    title: sectorTitle(x.industry_code),
    own_code: x.own_code,
    ownership: ownershipTitle(x.own_code),
    employment: suppressed ? null : num(x.annual_avg_emplvl),
    avg_weekly_wage: suppressed ? null : num(x.annual_avg_wkly_wage),
    avg_annual_pay: suppressed ? null : num(x.avg_annual_pay),
    establishments: num(x.annual_avg_estabs), // disclosed even when employment/wages are suppressed
    suppressed,
  };
}

// County employment/wages by NAICS SECTOR (agglvl 74, split by ownership), plus
// the all-industries, all-ownerships total (agglvl 70 / industry 10 / own 0).
export async function fetchQcewSectors(geo = LIBERTY, year, { log } = {}) {
  const got = await fetchQcewAnnual(geo, year, { log });
  if (!got.ok) return got;
  const sectors = got.records
    .filter((x) => x.agglvl_code === "74" && num(x.annual_avg_emplvl) != null)
    .map(shape)
    .sort((a, b) => (b.employment || 0) - (a.employment || 0));
  const withheld = sectors.filter((s) => s.suppressed);
  if (withheld.length) {
    log?.info(`QCEW ${geo.name} ${year}: ${withheld.length} sector(s) have employment/wages withheld for disclosure (${withheld.map((s) => s.title).join(", ")}) — reported as "not disclosed", not 0.`);
  }
  const totalRec = got.records.find((x) => x.industry_code === "10" && x.own_code === "0");
  return { ok: true, year, geo, total: totalRec ? shape(totalRec) : null, sectors };
}

// One NAICS sector's metric over a year range (loops annual slices). industryCode
// "10" + ownCode "0" = the all-industries total. measure ∈ employment |
// avg_weekly_wage | avg_annual_pay | establishments.
export async function fetchQcewSectorSeries(geo, { industryCode, ownCode = "5", measure = "employment", startYear, endYear, log } = {}) {
  const points = [];
  let lastYear = null;
  for (let y = startYear; y <= endYear; y++) {
    const got = await fetchQcewSectors(geo, y, { log });
    if (!got.ok) continue;
    lastYear = got;
    const row = industryCode === "10" ? got.total : got.sectors.find((s) => s.industry_code === industryCode && s.own_code === ownCode);
    if (row && row[measure] != null) points.push({ year: y, value: row[measure] });
  }
  const result = { ok: points.length > 0, points, measure, industryCode, ownCode, title: sectorTitle(industryCode) };
  if (!points.length && lastYear) {
    // No data under the requested ownership — surface which ownerships DO publish this sector,
    // so "no private data" isn't misread as "the sector doesn't exist" (e.g. NAICS 92 Public
    // administration exists only under government ownership).
    const owns = lastYear.sectors.filter((s) => s.industry_code === industryCode).map((s) => ({ own_code: s.own_code, ownership: s.ownership }));
    result.available_ownerships = owns;
    result.note = owns.length
      ? `No ${ownershipTitle(ownCode)} data for NAICS ${industryCode} (${sectorTitle(industryCode)}); it is published under: ${owns.map((o) => o.ownership).join(", ")}.`
      : `NAICS ${industryCode} not found for ${geo.name} in the requested years.`;
  }
  return result;
}
