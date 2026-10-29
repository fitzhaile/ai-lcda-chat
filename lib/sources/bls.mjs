// BLS (Bureau of Labor Statistics) adapter — county unemployment rate via the
// Local Area Unemployment Statistics (LAUS) series. Uses a POST (the key goes in
// the request body, not the URL).

import { LIBERTY } from "./geo.mjs";

export const bls = {
  id: "bls",
  name: "US Bureau of Labor Statistics",
  supports: (m) => m === "unemployment_rate",
  async fetchMetric(metric, { log, geo = LIBERTY } = {}) {
    if (metric !== "unemployment_rate") return null;
    const key = process.env.BLS_API_KEY;
    // LAUS county unemployment rate: LAU + CN + <fips> + 00000000 + 03
    const series = `LAUCN${geo.fips}0000000003`;
    const now = new Date().getFullYear();
    const body = { seriesid: [series], startyear: String(now - 1), endyear: String(now) };
    if (key) body.registrationkey = key;

    let res;
    try {
      res = await fetch("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000), // bound a stalled socket — don't hang the answer forever
      });
    } catch (e) {
      log?.warn(`bls: request failed (${e.message}).`);
      return null;
    }
    if (!res.ok) {
      log?.warn(`bls: HTTP ${res.status}.`);
      return null;
    }
    let j;
    try {
      j = JSON.parse(await res.text());
    } catch {
      return null;
    }
    if (j.status !== "REQUEST_SUCCEEDED") {
      log?.warn(`bls: ${j.status} — ${(j.message || []).join("; ")}`);
      return null;
    }
    const data = j?.Results?.series?.[0]?.data;
    if (!data?.length) return null;
    // newest monthly observation with a numeric value
    const point = data.find((d) => /^M\d\d$/.test(d.period) && /^-?\d/.test(d.value));
    if (!point) return null;

    return {
      value: Number(point.value),
      unit: "%",
      source: "bls",
      source_name: `US BLS, Local Area Unemployment Statistics, ${point.periodName} ${point.year}`,
      source_url: "https://www.bls.gov/lau/",
      as_of: `${point.periodName} ${point.year}`,
    };
  },
};

// Shared POST to the BLS timeseries API → the first series' data rows (or null).
async function blsPost(body, { log } = {}) {
  const key = process.env.BLS_API_KEY;
  if (key) body.registrationkey = key;
  let res;
  try {
    res = await fetch("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    log?.warn(`bls: request failed (${e.message}).`);
    return null;
  }
  if (!res.ok) {
    log?.warn(`bls: HTTP ${res.status}.`);
    return null;
  }
  let j;
  try {
    j = JSON.parse(await res.text());
  } catch {
    return null;
  }
  if (j.status !== "REQUEST_SUCCEEDED") {
    log?.warn(`bls: ${j.status} — ${(j.message || []).join("; ")}`);
    return null;
  }
  return j?.Results?.series?.[0]?.data || null;
}

// Annual-average county unemployment rate over a year range (LAUS). The BLS API
// returns the annual average as period "M13" when annualaverage:true.
export async function fetchLausSeries(geo = LIBERTY, { startYear, endYear, log } = {}) {
  const series = `LAUCN${geo.fips}0000000003`;
  const data = await blsPost({ seriesid: [series], startyear: String(startYear), endyear: String(endYear), annualaverage: true }, { log });
  if (!data) return { ok: false, reason: `BLS LAUS series unavailable for ${geo.name}.` };
  const points = data
    .filter((d) => d.period === "M13" && /^-?\d/.test(d.value))
    .map((d) => ({ year: Number(d.year), value: Number(d.value) }))
    .sort((a, b) => a.year - b.year);
  return { ok: points.length > 0, geo, unit: "%", points };
}
