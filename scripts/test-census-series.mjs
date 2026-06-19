// Validates ACS time-series fetch: default 5-year (complete) vs explicit 1-year
// (true series, with gaps reported). Free Census; no Claude.
// Run: node --env-file=.env scripts/test-census-series.mjs

import { fetchCensusSeries } from "../lib/sources/census-catalog.mjs";

const log = { info: (m) => console.log("  ·", m), warn: (m) => console.log("  ! ", m), step: () => {}, ok: () => {}, error: (m) => console.log("  ✗", m) };
const show = (r) => {
  if (r.error) { console.log("  ✗ unavailable:", r.error); return; } // the no-key / unresolved path returns {error}, with no series/gaps
  console.log(`product: ${r.product} | overlapping: ${r.overlapping} | gaps: [${r.gaps.join(", ")}]`);
  for (const [c, pts] of Object.entries(r.series)) console.log("  " + c + ":", pts.map((p) => `${p.year}:$${p.value.toLocaleString()}`).join("  "));
  console.log("  note:", r.note);
};

console.log("=== Liberty, default (expect complete 5-year) ===");
show(await fetchCensusSeries("B19013_001E", ["Liberty"], { startYear: 2014, endYear: 2023, log }));

console.log("\n=== Chatham, explicit product:'acs1' (expect true annual series, only 2020 missing) ===");
show(await fetchCensusSeries("B19013_001E", ["Chatham"], { product: "acs1", startYear: 2014, endYear: 2023, log }));
