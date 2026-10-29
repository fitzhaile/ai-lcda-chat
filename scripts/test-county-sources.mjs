// Verifies the county-aware source layer end-to-end against the real (free) APIs.
// No Claude calls. Run: node --env-file=.env scripts/test-county-sources.mjs

import { resolveCounty } from "../lib/sources/geo.mjs";
import { resolveMetric } from "../lib/sources/resolver.mjs";
import { fred } from "../lib/sources/fred.mjs";
import { fetchCensusVariables } from "../lib/sources/census-catalog.mjs";

const log = {
  info: (m) => console.log("   ·", m),
  warn: (m) => console.log("   ! ", m),
  step: () => {},
  ok: () => {},
  error: (m) => console.log("   ✗", m),
};

console.log("\n=== 1) County NAME resolution (FIPS from Census, not hand-typed) ===");
for (const name of ["liberty", "Chatham", "bryan county", "Atlantis"]) {
  const r = await resolveCounty(name, { log });
  console.log(r.ok ? `  "${name}" → ${r.geo.name} (FIPS ${r.geo.fips})` : `  "${name}" → cannot resolve: ${r.reason}`);
}

// Income/housing/population/poverty/etc. are NOT resolver metrics — they're fetched from
// the Census ACS catalog (any of its ~28k variables, discovered at query time). That
// catalog path — not the two-metric resolver below — answers the vast majority of the
// app's data questions, so exercise a SPREAD of variables across categories, not one.
console.log("\n=== 2) Census ACS catalog path — a spread of variables per county ===");
const ACS = [
  ["B19013_001E", "median household income", "$"],
  ["B25077_001E", "median home value", "$"],
  ["B25064_001E", "median gross rent", "$"],
  ["B01003_001E", "total population", ""],
  ["DP03_0128PE", "poverty rate", "%"],
];
const acsRes = await fetchCensusVariables(ACS.map((v) => v[0]), ["Liberty", "Chatham", "Bryan"], { log });
for (const r of acsRes) {
  if (!r.values?.length) { console.log(`  ${r.place}: UNAVAILABLE — ${r.reason || "no values"}`); continue; }
  const parts = ACS.map(([code, name, unit]) => {
    const v = r.values.find((x) => x.variable === code);
    return v ? `${name}=${unit === "$" ? "$" : ""}${v.value.toLocaleString()}${unit === "%" ? "%" : ""}` : `${name}=n/a`;
  });
  console.log(`  ${r.place}: ${parts.join("; ")}`);
}

console.log("\n=== 3) FRED fallback proof: fetch Chatham median income DIRECTLY from FRED ===");
const { geo: chatham } = await resolveCounty("Chatham", { log });
const f = await fred.fetchMetric("median_household_income", { geo: chatham, log });
console.log(
  f
    ? `  FRED returned $${f.value.toLocaleString()} from ${f.source_name} (as of ${f.as_of}) — per-county series pattern WORKS.`
    : `  FRED returned nothing — the per-county series pattern is wrong; fallback would silently fail.`,
);

console.log("\n=== 4) Unemployment rate (primary = BLS, fallback = FRED) for Chatham ===");
const ru = await resolveMetric("unemployment_rate", { geo: chatham, log });
console.log(
  ru.ok
    ? `  Chatham unemployment: ${ru.value}% via ${ru.source} (${ru.source_name})`
    : `  Chatham unemployment UNAVAILABLE — ${ru.error || ru.note || ""} tried ${ru.attempts.map((a) => a.source).join(", ")}`,
);
console.log("");
