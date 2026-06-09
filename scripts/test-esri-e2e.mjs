// End-to-end validation of the new ESRI + properties tools through the REAL agent
// (routing + verifier + claim grounding). Spends Claude budget.
//   Run: node --env-file=.env scripts/test-esri-e2e.mjs
import { answerQuestionAgentic } from "../lib/answer/agent.mjs";

const QUESTIONS = [
  // ESRI city estimate + label
  "What is the median household income in Hinesville?",
  // ESRI multi-geography comparison
  "Compare Hinesville and Midway on median household income.",
  // ESRI drive-time labor shed
  "How many people live within a 60-minute drive of I-95 Exit 76?",
  // whole-county ACS → should route to CENSUS, not ESRI (source-of-record test)
  "What is the median household income in Liberty County?",
  // property availability with a rail filter → get_lcda_fact sites_and_buildings
  "What rail-served industrial sites are available?",
  // incentives → get_lcda_fact
  "What tax incentives are available for manufacturers in Liberty County?",
  // qualitative retrieval → search_lcda_site (should answer qualitatively, verify, no bad numbers)
  "What rail lines and rail service are available in Liberty County?",
  // qualitative retrieval → search_lcda_site
  "Tell me about Liberty County's strategic assets.",
];

const TOOL_HINT = /ESRI area data|Reading LCDA dataset|Searched LCDA site|census|Census|QCEW|sector|BEA|nearby|Fetching .* for|unemployment|electricity|Fair Market|adjacency/i;

for (const q of QUESTIONS) {
  const trail = [];
  const rec = (lvl) => (m) => trail.push(`${lvl}: ${m}`);
  const log = { step: rec("step"), warn: rec("warn"), error: rec("error"), ok: rec("ok"), info: rec("info") };

  console.log("\n" + "=".repeat(80) + "\nQ: " + q + "\n" + "=".repeat(80));
  let res;
  try {
    res = await answerQuestionAgentic(q, { log });
  } catch (e) {
    console.log("THREW:", e.message);
    continue;
  }

  console.log("-- routing trail --");
  for (const t of trail) if (TOOL_HINT.test(t)) console.log("   " + t.slice(0, 120));

  console.log(`\nverified: ${res.verified} | data: ${res.data_availability} | sources_used: ${(res.sources_used || []).join(", ") || "—"}`);
  const a = res.answer;
  if (!a) {
    console.log("REFUSED (no verified answer).");
    for (const u of (res.verification?.unsupported || []).slice(0, 4)) console.log("   · " + u);
    continue;
  }
  console.log("summary:", a.summary);
  const gById = new Map(res.grounding.map((g) => [g.id, g]));
  for (const c of a.claims || []) {
    const g = gById.get(c.grounding_id) || {};
    console.log(`   ${c.id}=${c.value}${c.unit ? " " + c.unit : ""}  [src=${g.source} sourced=${g.sourced} as_of=${g.as_of || "—"}]  ${c.label}`);
  }
  if (a.data_gaps?.length) console.log("data_gaps:", a.data_gaps.join("; "));
}
console.log("\nDONE.");
