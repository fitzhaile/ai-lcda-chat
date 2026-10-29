// Offline check of the rewired tool layer (catalog-driven Census + narrowed
// get_economic_indicator). Hits free Census/BEA + local dataset; NO Claude.
// Run: node --env-file=.env scripts/test-tools.mjs

import { DATA_TOOLS, executeTool, loadDataset } from "../lib/answer/tools.mjs";
import { answerQuestionAgentic } from "../lib/answer/agent.mjs"; // import-only
import { METRICS } from "../lib/sources/metrics.mjs";

const grounding = [];
let n = 0;
const ground = (d) => {
  const id = `g${++n}`;
  grounding.push({ id, ...d });
  return id;
};
const log = { info: (m) => console.log("  ·", m), warn: (m) => console.log("  ! ", m), step: (m) => console.log("→", m), ok: (m) => console.log("  ✓", m), error: (m) => console.log("  ✗", m) };
const ctx = { ground, dataset: loadDataset(), log };

console.log("DATA_TOOLS:", DATA_TOOLS.map((t) => t.name).join(", "));
console.log("get_economic_indicator metric enum (should be gdp, unemployment_rate only):", Object.keys(METRICS).join(", "));

console.log("\n== census_search: 'percent below poverty' ==");
const s = await executeTool("census_search", { query: "percent of people below the poverty line" }, ctx);
console.log("  top:", s.candidates?.slice(0, 2).map((c) => `${c.variable} (${c.label})`).join(" | "));

console.log("\n== census_fetch: median household income (B19013_001E) for Liberty + Chatham ==");
const f = await executeTool("census_fetch", { variables: ["B19013_001E"], counties: ["Liberty", "Chatham"] }, ctx);
for (const r of f.results) console.log("  ", r.available === false ? `${r.county}: ${r.reason}` : r.values.map((v) => `${r.county}=${v.value} [${v.grounding_id}]`).join(""));

console.log("\n== get_economic_indicator: gdp for Liberty (BEA) ==");
const g = await executeTool("get_economic_indicator", { metric: "gdp", counties: ["Liberty"] }, ctx);
console.log("  ", JSON.stringify(g.results?.[0] || g));

console.log("\n== get_lcda_fact: employers 'target' ==");
const e = await executeTool("get_lcda_fact", { category: "major_employers", query: "target" }, ctx);
console.log("  ", e.items?.map((i) => `${i.name} emp=${i.employees?.value ?? "n/a"}`).join("; "));

console.log(`\nGrounding: ${grounding.length} datum(s)`);
for (const gg of grounding) console.log(`  ${gg.id}: ${gg.label} = ${gg.value} (${gg.source})`);
console.log("\nagent.mjs import →", typeof answerQuestionAgentic);
