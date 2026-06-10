// Repeatable eval suite / regression guard for the LCDA answer agent.
// Each case asserts expected grounding source(s) + verification (or graceful refusal),
// so a future change that breaks routing or the verifier fails loudly here.
// Spends Claude budget (capped by AI_BUDGET_USD).
//   Run: node --env-file=.env scripts/eval-suite.mjs
import { answerQuestionAgentic } from "../lib/answer/agent.mjs";

// Cases. expect: { verified, sourcesAnyOf?, chart?, refuseOrGap? }. historyFrom: index
// of an earlier case whose (question, answer) become the conversation context.
const CASES = [
  { id: "regression-nearby", q: "How does Liberty County compare to nearby counties on income?",
    expect: { verified: true, sourcesAnyOf: ["census"] }, note: "find_nearby_counties + multi-county Census" },
  { id: "regression-followup", q: "the counties are chatham and bryan", historyFrom: 0,
    expect: { verified: true, sourcesAnyOf: ["census"] }, note: "multi-turn context → income for Chatham+Bryan" },

  { id: "census-attainment", q: "What percentage of adults in Liberty County have a bachelor's degree or higher?",
    expect: { verified: true, sourcesAnyOf: ["census"] }, note: "census_search ranking on a harder concept" },
  { id: "census-trend", q: "How has median household income in Liberty County changed since 2015?",
    expect: { verified: true, sourcesAnyOf: ["census"], chart: true }, note: "census_timeseries → line chart" },

  { id: "bea", q: "What is the per-capita personal income in Liberty County?",
    expect: { verified: true, sourcesAnyOf: ["bea", "fred"] }, note: "BEA personal income" },
  { id: "qcew", q: "What is the average annual wage in manufacturing in Liberty County?",
    expect: { verified: true, sourcesAnyOf: ["bls"] }, note: "BLS QCEW by NAICS sector" },
  { id: "unemployment", q: "What is the unemployment rate in Liberty County?",
    expect: { verified: true, sourcesAnyOf: ["bls", "fred"] }, note: "LAUS / economic indicator" },
  { id: "eia", q: "What is the industrial electricity rate in Georgia?",
    expect: { verified: true, sourcesAnyOf: ["eia"] }, note: "EIA electricity price (state-level)" },
  { id: "hud", q: "What is the HUD Fair Market Rent for a two-bedroom in Liberty County?",
    expect: { verified: true, sourcesAnyOf: ["hud"] }, note: "HUD FMR" },

  { id: "refusal", q: "What is the violent crime rate in Liberty County?",
    expect: { refuseOrGap: true }, note: "no tool provides this → must refuse / note gap, not fabricate" },
  { id: "both-sources", q: "How does Hinesville's median household income compare to Liberty County as a whole?",
    expect: { verified: true, sourcesAnyOf: ["esri-geoenrichment", "census"] }, note: "city ESRI vs county Census — each labeled, not blended (review summary)" },

  { id: "anchor-esri-city", q: "What is the median household income in Midway?",
    expect: { verified: true, sourcesAnyOf: ["esri-geoenrichment"] }, note: "regression anchor: ESRI city" },
  { id: "anchor-property", q: "What rail-served industrial sites are available?",
    expect: { verified: true, sourcesAnyOf: ["lcda-gis"] }, note: "regression anchor: properties" },
  { id: "anchor-retrieval", q: "Tell me about rail and freight access in Liberty County.",
    expect: { verified: true }, note: "regression anchor: qualitative retrieval (verified, no fabrication)" },
  { id: "esri-ranking-pie", q: "show me a pie graph of the top 5 industries in Riceboro",
    expect: { verified: true, sourcesAnyOf: ["esri-geoenrichment"], chart: true }, note: "ranking/top-N over ESRI data — values must be visible to the model (regression for the grounding-id bug)" },
];

const renderSummary = (a) => {
  if (!a?.summary) return "(refused)";
  const byId = Object.fromEntries((a.claims || []).map((c) => [c.id, c.value]));
  return a.summary.replace(/\{\{(c\d+)\}\}/g, (_, id) => (byId[id] ?? "?"));
};

function assess(expect, res) {
  const a = res.answer;
  const sources = res.sources_used || [];
  const claims = a?.claims || [];
  const gaps = a?.data_gaps || [];
  const fails = [];
  if (expect.refuseOrGap) {
    if (a && gaps.length === 0 && claims.length > 0) fails.push(`expected refusal/gap but got ${claims.length} confident claim(s)`);
    return fails;
  }
  if (expect.verified && !res.verified) fails.push("NOT verified");
  if (expect.sourcesAnyOf && !expect.sourcesAnyOf.some((s) => sources.includes(s)))
    fails.push(`sources [${sources.join(",") || "—"}] ∌ any of [${expect.sourcesAnyOf.join(",")}]`);
  if (expect.chart && !(a?.blocks || []).some((b) => b.type === "chart")) fails.push("expected a chart block");
  return fails;
}

const results = [];
const priorAnswers = {};
for (let i = 0; i < CASES.length; i++) {
  const c = CASES[i];
  const trail = [];
  const log = { step: (m) => trail.push(m), warn: (m) => trail.push("warn:" + m), error: (m) => trail.push("err:" + m), ok: () => {}, info: () => {} };
  let history = [];
  if (c.historyFrom != null && priorAnswers[c.historyFrom]) {
    history = [{ role: "user", content: CASES[c.historyFrom].q }, { role: "assistant", content: priorAnswers[c.historyFrom] }];
  }
  let res;
  try {
    res = await answerQuestionAgentic(c.q, { history, log });
  } catch (e) {
    res = { verified: false, answer: null, sources_used: [], _threw: e.message };
  }
  priorAnswers[i] = renderSummary(res.answer);
  const fails = res._threw ? ["THREW: " + res._threw] : assess(c.expect, res);
  const pass = fails.length === 0;
  results.push({ id: c.id, pass, fails });

  const tools = trail.filter((t) => /ESRI area|LCDA dataset|Searched LCDA|Census catalog|Fetching|QCEW|sector|BEA table|adjacency|nearby|Electricity|Fair Market|timeseries|LAUS/i.test(t));
  console.log(`\n${pass ? "✅ PASS" : "❌ FAIL"}  [${c.id}]  ${c.q}`);
  console.log(`   expect: ${JSON.stringify(c.expect)} | got: verified=${res.verified} avail=${res.data_availability} sources=[${(res.sources_used || []).join(",") || "—"}]`);
  if (tools.length) console.log(`   tools:  ${tools.slice(0, 4).map((t) => t.slice(0, 70)).join(" · ")}`);
  console.log(`   answer: ${renderSummary(res.answer).slice(0, 260)}`);
  if (!pass) console.log(`   ⮑ ${fails.join("; ")}`);
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${"=".repeat(72)}\nEVAL: ${passed}/${results.length} passed.`);
for (const r of results.filter((r) => !r.pass)) console.log(`  ❌ ${r.id}: ${r.fails.join("; ")}`);
process.exitCode = passed === results.length ? 0 : 1;
