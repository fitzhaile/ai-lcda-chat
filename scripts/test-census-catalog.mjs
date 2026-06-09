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
