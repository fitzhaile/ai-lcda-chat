// Test CLI for the answer engine (mock composer — no live Claude call).
//
//   node --env-file=.env scripts/ask.mjs "What is the median household income and GDP?"
//   node --env-file=.env scripts/ask.mjs --bad "..."   # use the fabricating composer
//
// (npm run ask -- "..."   /   npm run ask:bad -- "...")

import { createLogger } from "../scraper/lib/log.mjs";
import { answerQuestion } from "../lib/answer/orchestrator.mjs";
import { mockCompose, mockComposeBad } from "../lib/answer/compose-mock.mjs";
import { claudeCompose } from "../lib/answer/compose-claude.mjs";
import { budgetStatus, MODEL } from "../lib/ai/anthropic.mjs";

const log = createLogger();
const args = process.argv.slice(2);
const bad = args.includes("--bad");
const live = args.includes("--live");
const question =
  args.filter((a) => !a.startsWith("--")).join(" ").trim() ||
  "What is the median household income and GDP of Liberty County?";

const compose = bad ? mockComposeBad : live ? claudeCompose : mockCompose;
const composerName = bad
  ? "MOCK-BAD (fabricates a value — should FAIL verification)"
  : live
    ? `CLAUDE ${MODEL} (LIVE — real spend)`
    : "MOCK (correctly grounded)";

log.info(`Question: ${question}`);
log.info(`Composer: ${composerName}`);
if (live) {
  const b = budgetStatus();
  log.info(`Budget before: $${b.total.toFixed(4)} spent of $${b.budget.toFixed(2)} (${b.calls} prior calls).`);
}
log.blank();

const result = await answerQuestion(question, { compose, log });

log.blank();
log.step("RESULT");
log.info(`Verified:           ${result.verified ? "YES ✓" : "NO ✗"}`);
log.info(`Data availability:  ${result.data_availability}`);
log.info(`Sources used:       ${result.sources_used.join(", ") || "none"}`);
log.info(`Sources attempted:  ${result.sources_attempted.join(", ") || "none"}`);

if (result.answer) {
  log.blank();
  log.info("Rendered answer (claim tokens resolved to verified values):");
  console.log(renderToText(result.answer));
}

if (!result.verified) {
  log.blank();
  log.error("Verification failures (answer withheld / would be regenerated):");
  for (const f of result.verification.unsupported.slice(0, 12)) log.error(`  - ${f}`);
  process.exitCode = bad ? 0 : 1; // a caught bad answer is the expected outcome for --bad
}

if (live) {
  const b = budgetStatus();
  log.blank();
  log.info(`Budget after: $${b.total.toFixed(4)} of $${b.budget.toFixed(2)} spent — $${b.remaining.toFixed(4)} remaining (${b.calls} live calls total).`);
}

// Minimal text renderer: resolves {{claim}} tokens and chart/table claim refs.
function renderToText(ans) {
  const claim = new Map(ans.claims.map((c) => [c.id, c]));
  const fmt = (c) => {
    if (!c || c.value == null) return "(n/a)";
    if (c.unit === "$") return "$" + Math.round(c.value).toLocaleString("en-US");
    if (c.unit === "%") return `${c.value}%`;
    return `${Number(c.value).toLocaleString("en-US")}${c.unit ? ` ${c.unit}` : ""}`;
  };
  const resolve = (text) => text.replace(/\{\{([^}]+)\}\}/g, (_, id) => fmt(claim.get(id.trim())));
  const out = [];
  out.push("  SUMMARY: " + resolve(ans.summary));
  if (ans.data_gaps?.length) out.push("  DATA GAPS: " + ans.data_gaps.join("; "));
  out.push("");
  for (const b of ans.blocks) {
    if (b.type === "text") out.push("  " + resolve(b.text));
    else if (b.type === "callout") out.push(`  [${b.variant}] ` + resolve(b.text));
    else if (b.type === "chart") {
      out.push(`  [chart: ${b.chart_type}] ${b.title}`);
      for (const p of b.points) out.push(`      ${p.label}: ${fmt(claim.get(p.claim_id))}`);
      if (b.source_note) out.push(`      (${b.source_note})`);
    } else if (b.type === "table") {
      out.push(`  [table] ${b.title}`);
      out.push("      " + b.columns.join(" | "));
      for (const row of b.rows) out.push("      " + row.map((cell) => (cell.claim_id ? fmt(claim.get(cell.claim_id)) : cell.text)).join(" | "));
    }
  }
  return out.join("\n");
}
