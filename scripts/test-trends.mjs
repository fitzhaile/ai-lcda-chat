// Verifies time-series across BLS (LAUS + QCEW) and BEA. Spends budget. Server up.
//   node scripts/test-trends.mjs
const BASE = "http://localhost:3000";
async function ask(q) {
  const res = await fetch(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: q }) });
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const rd = res.body.getReader(); const dec = new TextDecoder(); let buf = ""; const out = { answer: null, error: null };
  for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let nl; while ((nl = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1); if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; } if (ev.type === "answer") out.answer = ev.answer; else if (ev.type === "error") out.error = ev.text; } }
  return out;
}
for (const q of [
  "How has unemployment in Liberty County changed over the past decade?",
  "How has Liberty County's per capita personal income changed over time?",
  "How has manufacturing employment in Liberty County changed in recent years?",
]) {
  const r = await ask(q); const a = r.answer;
  console.log(`\n${"=".repeat(74)}\nQ: ${q}\n${"=".repeat(74)}`);
  if (r.error) { console.log("ERROR:", r.error); continue; }
  console.log(`verified: ${a?.verified} | sources: ${(a?.sources_used || []).join(", ")}`);
  for (const b of a?.answer?.blocks || []) if (b.type === "chart") console.log(`  chart:${b.chart_type} (${b.points?.length} pts) — ${b.title}`);
  console.log("  grounded:", (a?.grounding || []).length, "| sample:", (a?.grounding || [])[0]?.source_name);
  console.log("  summary:", a?.answer?.summary);
}
