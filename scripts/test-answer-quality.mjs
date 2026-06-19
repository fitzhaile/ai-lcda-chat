// Live answer-QUALITY suite (spends Claude budget) — guards the cross-cutting
// answer properties the existing eval-suite (accuracy/routing) does NOT check,
// each tied to a real regression hit in this codebase:
//   • no spurious refusal — a valid LCDA question must return a verified answer
//     with content, never the guaranteed-refusal failure.
//   • completeness — broad "what's available" answers must surface the page
//     programs (the incentives miss): a lenient "must-mention >= N of" checklist
//     that the OLD single-source answer would have failed and the fixed one passes.
//   • no Markdown in prose — prose renders verbatim; **bold**/##/pipe-tables are bugs.
//   • graceful refusal — an unanswerable question must respond cleanly (no error
//     event, no fabricated number), not crash.
// Run with the dev server up:  node scripts/test-answer-quality.mjs
//
// Honest limit: the completeness checklist only catches MISSING KNOWN terms — it
// can't prove an answer is fully complete, only flag gross omission of expected
// content. It would have caught the incentives miss; it won't catch unknown gaps.

const BASE = process.env.BASE || "http://localhost:3000";
let pass = 0, fail = 0;
const assert = (ok, what) => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`); return ok; };

async function ask(question) {
  let res;
  try {
    res = await fetch(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) });
  } catch (e) {
    return { error: `Could not reach the dev server at ${BASE} (${e.message}) — is it running? Start it with: npm run dev` };
  }
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = ""; const out = { result: null, composed: null, error: null };
  for (;;) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let nl; while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line) continue;
      try {
        const ev = JSON.parse(line);
        // The "answer" event payload is the RESULT object (verified at top); the
        // composed answer (summary/blocks/claims) is nested at result.answer.
        if (ev.type === "answer") { out.result = ev.answer; out.composed = ev.answer?.answer; }
        if (ev.type === "error") out.error = ev.text;
      } catch {} } }
  return out;
}

const fullText = (a) => {
  const ans = a?.composed; if (!ans) return "";
  const parts = [ans.summary || ""];
  for (const b of ans.blocks || []) {
    parts.push(b.text || "", b.title || "", b.source_note || "");
    for (const row of b.rows || []) for (const c of row || []) parts.push(c?.text || "");
  }
  return parts.join(" ").toLowerCase();
};
const proseOf = (a) => [a?.composed?.summary || ""].concat((a?.composed?.blocks || []).filter((b) => b.type === "text" || b.type === "callout").map((b) => b.text || "")).join("\n");
const hasMarkdown = (s) => /\*\*|^#{1,6}\s|^\s*[-*]\s|\|/m.test(s);
const mustMention = (text, terms, min) => { const hit = terms.filter((t) => text.includes(t)); return { ok: hit.length >= min, hit }; };

// Each: a valid LCDA question, the completeness checklist, and the min hits.
const QUALITY = [
  { label: "incentives", q: "What incentives are available to new businesses?",
    terms: ["inventory", "abatement", "bond", "exemption", "foreign trade", "quality job", "investment tax"], min: 2 },
  { label: "workforce", q: "Tell me about the available workforce.",
    terms: ["training", "labor", "commute", "military", "spouse", "quickstart"], min: 2 },
  { label: "logistics", q: "Describe Liberty County's logistics and freight access.",
    terms: ["port", "rail", "interstate", "i-95", "savannah", "highway"], min: 2 },
];

for (const c of QUALITY) {
  console.log(`\n== ${c.label}: ${c.q} ==`);
  const a = await ask(c.q);
  assert(!a.error && a.result, `responded with an answer (no error event)${a.error ? " — " + a.error : ""}`);
  assert(a.result?.verified === true, `verified (no spurious refusal) — got ${a.result?.verified}`);
  const mm = mustMention(fullText(a), c.terms, c.min);
  assert(mm.ok, `surfaces page programs — ≥${c.min} of expected terms (matched: ${mm.hit.join(", ") || "NONE"})`);
  assert(!hasMarkdown(proseOf(a)), "no Markdown in prose");
}

console.log("\n== numeric/agency: median household income in Liberty County ==");
{
  const a = await ask("What is the median household income in Liberty County?");
  assert(!a.error && a.result, "responded with an answer");
  assert(a.result?.verified === true, `verified — got ${a.result?.verified}`);
  assert((a.composed?.claims || []).some((c) => typeof c.value === "number"), "carries at least one grounded numeric claim");
  assert(!hasMarkdown(proseOf(a)), "no Markdown in prose");
}

console.log("\n== graceful refusal: a metric the app doesn't publish (violent crime rate) ==");
{
  const a = await ask("What is the violent crime rate in Liberty County?");
  assert(!a.error, `no error event / no crash — responded gracefully${a.error ? " — " + a.error : ""}`);
  assert(!!a.result, "produced an answer object (refusal or qualitative), not a thrown failure");
  // Must NOT fabricate a crime-rate number: any claim present must be grounded (verified path guarantees this).
  assert(a.result?.verified === true || (a.composed?.data_gaps || []).length > 0 || a.composed == null, "handled as verified/qualitative or an explicit data gap — never a fabricated figure");
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
