// EIA (US Energy Information Administration) — average retail electricity price by
// state and sector (industrial/commercial/residential), cents per kWh. A key
// site-selection cost. NOTE: EIA retail price is STATE-LEVEL, so for Liberty County
// this is the Georgia rate — callers must label it as such. Time-series capable.
// The api_key goes in the URL (redacted in logs by fetchText's redactUrl).

import { fetchText } from "../../scraper/lib/http.mjs";

const SECTORS = { residential: "RES", commercial: "COM", industrial: "IND", transportation: "TRA", all: "ALL" };
export const sectorCode = (s) => SECTORS[String(s || "industrial").toLowerCase()] || "IND";

export async function fetchElectricityPrice(stateUSPS = "GA", { sector = "industrial", startYear, endYear, log } = {}) {
  const key = process.env.EIA_API_KEY;
  if (!key) { log?.warn("eia: EIA_API_KEY not set."); return { ok: false, reason: "EIA_API_KEY not set." }; }
  const sid = sectorCode(sector);
  const url =
    `https://api.eia.gov/v2/electricity/retail-sales/data/?frequency=annual&data[0]=price` +
    `&facets[stateid][]=${stateUSPS}&facets[sectorid][]=${sid}` +
    `&sort[0][column]=period&sort[0][direction]=asc&start=${startYear}&end=${endYear}&api_key=${key}`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 25000 });
  if (!r.ok) return { ok: false, reason: `EIA unavailable (${r.error || "HTTP " + r.status}).` };
  let j;
  try { j = JSON.parse(r.text); } catch { return { ok: false, reason: "EIA returned non-JSON." }; }
  const rows = j?.response?.data || [];
  const points = rows
    .map((d) => ({ year: Number(d.period), value: Number(d.price) }))
    .filter((p) => Number.isFinite(p.year) && Number.isFinite(p.value))
    .sort((a, b) => a.year - b.year);
  if (!points.length) return { ok: false, reason: `No EIA electricity price for ${stateUSPS}/${sid}.` };
  return { ok: true, stateUSPS, sector: sid, sectorName: rows[0]?.sectorName || sector, stateName: rows[0]?.stateDescription || stateUSPS, unit: "cents/kWh", points };
}
