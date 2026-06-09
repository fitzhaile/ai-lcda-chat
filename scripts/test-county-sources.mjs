// Verifies the county-aware source layer end-to-end against the real (free) APIs.
// No Claude calls. Run: node --env-file=.env scripts/test-county-sources.mjs

import { resolveCounty } from "../lib/sources/geo.mjs";
import { resolveMetric } from "../lib/sources/resolver.mjs";
import { fred } from "../lib/sources/fred.mjs";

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

console.log("\n=== 2) Median household income per county (primary source = Census) ===");
const counties = ["Liberty", "Chatham", "Bryan"];
for (const name of counties) {
  const { geo } = await resolveCounty(name, { log });
  const res = await resolveMetric("median_household_income", { geo, log });
  console.log(
    res.ok
      ? `  ${geo.name}: $${res.value.toLocaleString()} via ${res.source} (${res.source_name}, as of ${res.as_of})`
      : `  ${geo.name}: UNAVAILABLE — tried ${res.attempts.map((a) => a.source).join(", ")}`,
  );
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
    : `  Chatham unemployment UNAVAILABLE — tried ${ru.attempts.map((a) => a.source).join(", ")}`,
);
console.log("");
