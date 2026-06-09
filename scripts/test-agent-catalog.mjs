// Live end-to-end test of the catalog-driven agent. Each question is its own new
// chat. Proves: (a) metrics NOT in the old 6-item enum now work (poverty,
// education), (b) the agent names the ACS variable, (c) no regression on income
// comparison / GDP / unemployment. Spends Claude budget. Dev server must be up.
//   node scripts/test-agent-catalog.mjs

const BASE = "http://localhost:3000";

async function ask(question) {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question }),
  });
  if (!res.ok) return { error: `HTTP ${res.status}: ${await res.text()}`, tools: [] };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out = { answer: null, error: null, tools: [] };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "status" && /Census catalog|Fetching|via |→ g/.test(ev.text)) out.tools.push(ev.text);
      else if (ev.type === "answer") out.answer = ev.answer;
      else if (ev.type === "error") out.error = ev.text;
    }
  }
  return out;
}

const QUESTIONS = [
  "What is the poverty rate in Liberty County?",
  "What share of adults in Liberty County have a bachelor's degree or higher?",
  "How does Liberty County's median household income compare to Chatham and Bryan?",
  "What is Liberty County's GDP?",
  "What's the unemployment rate in Liberty County?",
];

for (const q of QUESTIONS) {
  const r = await ask(q);
  console.log(`\n${"=".repeat(74)}\nQ: ${q}\n${"=".repeat(74)}`);
  if (r.error) { console.log("ERROR:", r.error); continue; }
  const a = r.answer;
  console.log(`verified: ${a?.verified} | data: ${a?.data_availability} | sources: ${(a?.sources_used || []).join(", ") || "—"}`);
  console.log("summary:", a?.answer?.summary || "(none)");
  for (const c of a?.answer?.claims || []) console.log(`   claim ${c.id} = ${c.value} ${c.unit || ""}  (${c.label})`);
  // show the authoritative variable/series each value came from
  for (const g of a?.grounding || []) console.log(`   src ${g.id}: ${g.source_name}`);
  if (a?.answer?.data_gaps?.length) console.log("   data_gaps:", a.answer.data_gaps.join("; "));
}
console.log("");
