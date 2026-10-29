// HUD Fair Market Rents (FMR) — the rent standard HUD sets (≈40th-percentile gross
// rent) by bedroom size, at the county / metro-FMR-area level. This is the source
// for housing-cost questions framed as Fair Market Rent. NOTE: FMR is a DIFFERENT
// measure than Census ACS "median gross rent" (an actual median) — they should not
// be conflated. Auth is a Bearer token (HUD_API_TOKEN), so this uses raw fetch.

import { LIBERTY } from "./geo.mjs";

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };

export async function fetchFmr(geo = LIBERTY, { year, log } = {}) {
  const token = process.env.HUD_API_TOKEN;
  if (!token) { log?.warn("hud: HUD_API_TOKEN not set."); return { ok: false, reason: "HUD_API_TOKEN not set." }; }
  const years = year ? [year] : [2025, 2024];
  for (const y of years) {
    const url = `https://www.huduser.gov/hudapi/public/fmr/statedata/${geo.stateUSPS}?year=${y}`;
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) }); // bound a stalled socket
    } catch (e) {
      log?.warn(`hud: request failed (${e.message}).`);
      continue;
    }
    if (!res.ok) { log?.warn(`hud: HTTP ${res.status} for ${geo.stateUSPS} FY${y}.`); continue; }
    let j;
    try { j = JSON.parse(await res.text()); } catch { continue; }
    const counties = j?.data?.counties || [];
    const row = counties.find((c) => String(c.fips_code).startsWith(geo.fips));
    if (!row) { log?.warn(`hud: ${geo.name} not found in FMR FY${y}.`); continue; }
    log?.info(`hud: FY${y} Fair Market Rents for ${geo.name} (${row.metro_name || row.county_name}).`);
    return {
      ok: true,
      year: y,
      geo,
      area: row.metro_name || row.county_name,
      percentile: num(row["FMR Percentile"]),
      rents: {
        efficiency: num(row.Efficiency),
        one_bedroom: num(row["One-Bedroom"]),
        two_bedroom: num(row["Two-Bedroom"]),
        three_bedroom: num(row["Three-Bedroom"]),
        four_bedroom: num(row["Four-Bedroom"]),
      },
    };
  }
  return { ok: false, reason: `HUD FMR unavailable for ${geo.name}.` };
}
