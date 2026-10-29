// Proves the FRED fallback the agent relies on: we sabotage BLS (the PRIMARY for the
// unemployment rate) with an invalid key, then confirm resolveMetric still returns a
// value — from FRED.
//
// SCOPE NOTE: the hand-mapped resolver now owns only TWO metrics (gdp, unemployment_rate)
// — every other indicator (the whole Census ACS catalog, BEA tables, QCEW sectors, EIA,
// HUD, ESRI, the LCDA dataset) is discovered elsewhere. Of those two, only
// unemployment_rate has a FRED equivalent, so it's the one metric that can exercise this
// fallback. This test is deliberately narrow to the resolver path; the broad data
// coverage is tested via the catalog/source paths, not here.
// No Claude call. Run: node --env-file=.env scripts/test-fred-fallback.mjs

import { resolveCounty } from "../lib/sources/geo.mjs";
import { resolveMetric } from "../lib/sources/resolver.mjs";

const log = {
  info: (m) => console.log("  ·", m),
  warn: (m) => console.log("  ! ", m),
  step: () => {},
  ok: () => {},
  error: (m) => console.log("  ✗", m),
};

// Sabotage BLS (read at call time inside the adapter) so the primary fails and FRED takes over.
process.env.BLS_API_KEY = "INVALID_KEY_TO_FORCE_FALLBACK";

const { geo } = await resolveCounty("Chatham", { log }); // uses cached roster
console.log(`\nFetching Chatham unemployment rate with BLS deliberately broken…\n`);
const res = await resolveMetric("unemployment_rate", { geo, log });

console.log("\nResult:");
if (res.ok) {
  console.log(`  Chatham unemployment rate = ${res.value}% via ${res.source} (${res.source_name}, as of ${res.as_of})`);
  console.log(`  Attempts in order: ${res.attempts.map((a) => `${a.source}:${a.ok ? "ok" : "fail"}`).join(" → ")}`);
  console.log(res.source === "fred" ? "\n  ✓ FRED fallback fired exactly as intended." : `\n  ! Expected FRED, got ${res.source} (BLS may have ignored the bad key).`);
} else {
  console.log(`  UNAVAILABLE — ${res.error || res.note || "no detail given"}. Tried: ${res.attempts.map((a) => a.source).join(", ") || "(none)"}. Fallback did NOT save it.`);
}
console.log("");
