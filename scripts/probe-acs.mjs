// Read-only investigation (no build): (1) which nearby counties have ACS 1-year
// estimates — i.e. a TRUE non-overlapping series — and (2) a signal for ACS table
// structure changes around 2017 (table counts per 5-year vintage).
// Run: node --env-file=.env scripts/probe-acs.mjs

const KEY = process.env.CENSUS_API_KEY;
async function getJson(url) {
  const r = await fetch(url);
  const t = await r.text();
  try {
    return { ok: r.ok, status: r.status, data: JSON.parse(t) };
  } catch {
    return { ok: r.ok, status: r.status, text: t.slice(0, 160) };
  }
}

console.log("=== (1) ACS 1-year (acs1) availability, 2023 — median household income B19013_001E ===");
console.log("    (1-year is only published for areas with population >= 65,000)\n");
const counties = { Liberty: "179", Chatham: "051", Bryan: "029", Long: "183", Tattnall: "267", "Effingham": "103" };
for (const [name, fips] of Object.entries(counties)) {
  const r = await getJson(`https://api.census.gov/data/2023/acs/acs1?get=NAME,B19013_001E&for=county:${fips}&in=state:13&key=${KEY}`);
  if (r.data && r.data[1]) console.log(`  ${name.padEnd(10)} (${fips}): 1-YEAR AVAILABLE  → $${Number(r.data[1][1]).toLocaleString()}`);
  else console.log(`  ${name.padEnd(10)} (${fips}): no 1-year (HTTP ${r.status})  ${r.text || ""}`);
}

console.log("\n=== (2) ACS 5-year table (group) counts by vintage — structure-change signal ===\n");
for (const y of [2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023]) {
  const r = await getJson(`https://api.census.gov/data/${y}/acs/acs5/groups.json`);
  const n = r.data?.groups?.length;
  console.log(`  ${y}: ${n != null ? n + " tables" : "unavailable (HTTP " + r.status + ")"}`);
}
