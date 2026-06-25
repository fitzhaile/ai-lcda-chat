// Validates the catalog-driven Census layer: does concept search surface the right
// variable, and does fetch return real values? Free Census calls; no Claude.
// Run: node --env-file=.env scripts/test-census-catalog.mjs

import { loadCatalog, searchCensusVariables, fetchCensusVariables } from "../lib/sources/census-catalog.mjs";

const log = {
  info: (m) => console.log("  ·", m),
  warn: (m) => console.log("  ! ", m),
  step: () => {},
  ok: () => {},
  error: (m) => console.log("  ✗", m),
};

const cat = await loadCatalog({ log });
console.log(`\nCatalog loaded: ${Object.keys(cat).length} ACS estimate variables.\n`);

const concepts = [
  "median household income",
  "percent of people below the poverty line",
  "bachelor's degree or higher educational attainment",
  "median gross rent",
  "median age",
  "mean travel time to work commute",
];

for (const q of concepts) {
  const hits = await searchCensusVariables(q, { limit: 3, log });
  console.log(`"${q}"`);
  for (const h of hits) console.log(`    ${h.variable}  [${h.dataset}]  ${h.label}`);
  console.log("");
}

console.log("== Fetch top pick for 'median household income' across 2 counties ==");
const top = (await searchCensusVariables("median household income", { limit: 1, log }))[0];
console.log(`chosen variable: ${top.variable} — ${top.label}`);
const rows = await fetchCensusVariables([top.variable], ["Liberty", "Chatham"], { log });
for (const r of rows) {
  if (r.available === false) console.log(`  ${r.county}: unavailable — ${r.reason}`);
  else for (const v of r.values) console.log(`  ${r.county}: ${v.value} ${v.unit} (${v.variable})`);
}
console.log("");

// ---- AUDIT-01: curated aliases must surface the canonical variable at #1 -------
// These phrasings were misranked by the bare lexical search (canonical variable
// buried under a cross-tab or an age-banded count). The alias map must now pin the
// canonical variable first. Codes are verified to exist in the live catalog below.
console.log("== AUDIT-01: canonical variable ranks #1 for the targeted phrasings ==");
const EXPECT = [
  ["total population", "B01003_001E"], // was B25026 (occupied-housing-units only)
  ["median income", "B19013_001E"], // was B06011 (individual income)
  ["median household income", "B19013_001E"],
  ["poverty rate", "DP03_0128PE"], // was B17020 age-banded counts
  ["per capita income", "B19301_001E"],
  ["median age", "B01002_001E"],
  ["median gross rent", "B25064_001E"],
  ["median home value", "B25077_001E"],
];
let auditFailures = 0;
for (const [q, want] of EXPECT) {
  const hit = (await searchCensusVariables(q, { limit: 1, log }))[0];
  const got = hit?.variable;
  const ok = got === want;
  if (!ok) auditFailures++;
  console.log(`  ${ok ? "✓" : "✗"} "${q}" → ${got || "(none)"}${ok ? "" : `  (expected ${want})`}`);
}
const ALIAS_CODES = ["B01003_001E", "B19013_001E", "B19301_001E", "B01002_001E", "DP03_0128PE", "B25064_001E", "B25077_001E"];
const missing = ALIAS_CODES.filter((c) => !cat[c]);
if (missing.length) {
  auditFailures++;
  console.log(`  ✗ curated alias codes absent from the live catalog: ${missing.join(", ")} (fabricated/renamed codes — fix CANONICAL_ALIASES)`);
} else {
  console.log(`  ✓ all ${ALIAS_CODES.length} curated alias codes exist in the live catalog`);
}
console.log(auditFailures ? `\nAUDIT-01 CHECK FAILED (${auditFailures} problem(s)).` : "\nAUDIT-01 CHECK PASSED.");
process.exit(auditFailures ? 1 : 0);
