// Consolidated live test of all three generalized sources + regression. Each is
// its own new chat. Spends Claude budget. Dev server must be up.
//   node scripts/test-agent-all.mjs

const BASE = "http://localhost:3000";

async function ask(question) {
  const res = await fetch(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) });
  if (!res.ok) return { error: `HTTP ${res.status}: ${await res.text()}` };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out = { answer: null, error: null };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "answer") out.answer = ev.answer;
      else if (ev.type === "error") out.error = ev.text;
    }
  }
  return out;
}

const QUESTIONS = [
  "How has median household income in Liberty County changed over the last several years?",
  "How many manufacturing jobs are in Liberty County, and what do they pay?",
  "What is Liberty County's per capita personal income?",
  "Which industry sectors employ the most people in Liberty County?",
  "How does Liberty County's median household income compare to Chatham and Bryan?",
];

for (const q of QUESTIONS) {
  const r = await ask(q);
  console.log(`\n${"=".repeat(76)}\nQ: ${q}\n${"=".repeat(76)}`);
  if (r.error) { console.log("ERROR:", r.error); continue; }
  const a = r.answer;
  console.log(`verified: ${a?.verified} | data: ${a?.data_availability} | sources: ${(a?.sources_used || []).join(", ") || "—"}`);
  console.log("summary:", a?.answer?.summary || "(none)");
  const blocks = (a?.answer?.blocks || []).map((b) => (b.type === "chart" ? `chart:${b.chart_type}(${b.points?.length}pts)` : b.type)).join(", ");
  if (blocks) console.log("blocks:", blocks);
  const g = a?.grounding || [];
  console.log(`grounded ${g.length}; sample source: ${g[0]?.source_name || "—"}`);
}
console.log("");
