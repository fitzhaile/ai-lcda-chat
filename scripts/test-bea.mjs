// Validates catalog-driven BEA: discovery search + units-applied fetch. Free BEA.
// Run: node --env-file=.env scripts/test-bea.mjs

import { searchBea, fetchBeaSeries } from "../lib/sources/bea-catalog.mjs";
import { LIBERTY } from "../lib/sources/geo.mjs";

const log = { info: (m) => console.log("  ·", m), warn: (m) => console.log("  ! ", m), step: () => {}, ok: () => {}, error: (m) => console.log("  ✗", m) };

for (const q of ["per capita personal income", "total personal income", "personal income dividends interest and rent", "GDP by county"]) {
  const hits = await searchBea(q, { limit: 3, log });
  console.log(`\n"${q}"`);
  for (const h of hits) console.log(`   ${h.table} / line ${h.linecode}: ${h.line_desc}`);
}

console.log("\n=== fetch CAINC1 line 3 (per-capita personal income), Liberty 2017–2023 ===");
const r = await fetchBeaSeries("CAINC1", "3", LIBERTY, { startYear: 2017, endYear: 2023, log });
console.log(r.ok ? `  unit: "${r.unit}" | ${r.points.map((p) => `${p.year}:${p.value.toLocaleString()}`).join("  ")}` : `  FAILED: ${r.reason}`);
