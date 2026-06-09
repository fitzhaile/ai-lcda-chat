// Proves the Census→FRED fallback the agent relies on: we sabotage the Census key
// so the primary source fails, then confirm resolveMetric still returns a value —
// from FRED. County-name resolution still works because the GA roster is cached.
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

// Sabotage Census (read at call-time inside the adapter) to force a fallback.
process.env.CENSUS_API_KEY = "INVALID_KEY_TO_FORCE_FALLBACK";

const { geo } = await resolveCounty("Chatham", { log }); // uses cached roster
console.log(`\nFetching Chatham median household income with Census deliberately broken…\n`);
const res = await resolveMetric("median_household_income", { geo, log });

console.log("\nResult:");
if (res.ok) {
  console.log(`  Chatham median household income = $${res.value.toLocaleString()} via ${res.source} (${res.source_name}, as of ${res.as_of})`);
  console.log(`  Attempts in order: ${res.attempts.map((a) => `${a.source}:${a.ok ? "ok" : "fail"}`).join(" → ")}`);
  console.log(res.source === "fred" ? "\n  ✓ FRED fallback fired exactly as intended." : "\n  ! Expected FRED, got " + res.source);
} else {
  console.log(`  UNAVAILABLE — tried ${res.attempts.map((a) => a.source).join(", ")}. Fallback did NOT save it.`);
}
console.log("");
