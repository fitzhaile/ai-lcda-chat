// Verifies #1 (5-year overlap caveat renders on trend charts) and #4 (nearby =
// authoritative Census adjacency, not guessed). Spends Claude budget. Server up.
//   node scripts/test-geo-caveat.mjs

const BASE = "http://localhost:3000";
async function ask(question) {
  const res = await fetch(`${BASE}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question }) });
  if (!res.ok) return { error: `HTTP ${res.status}` };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out = { answer: null, error: null, sawNearbyTool: false };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.type === "status" && /Nearby =/.test(ev.text)) out.sawNearbyTool = ev.text;
      else if (ev.type === "answer") out.answer = ev.answer;
      else if (ev.type === "error") out.error = ev.text;
    }
  }
  return out;
}
const counties = (a) => [...new Set((a?.grounding || []).map((g) => (g.label || "").split(" — ")[0]).filter(Boolean))];

console.log("=== #1 — trend chart must carry the 5-year overlap caveat ===");
let r = await ask("How has median household income in Liberty County changed since 2015?");
let a = r.answer;
console.log("verified:", a?.verified);
for (const b of a?.answer?.blocks || []) if (b.type === "chart") console.log(`  chart(${b.chart_type}) source_note: ${b.source_note || "(NONE — caveat missing!)"}`);

console.log("\n=== #4 — 'nearby counties' must come from the adjacency file ===");
r = await ask("How does Liberty County compare to nearby counties on income?");
a = r.answer;
console.log("verified:", a?.verified);
console.log("nearby tool fired:", r.sawNearbyTool || "NO (guessed?)");
console.log("counties in answer:", counties(a).join(", "));
console.log("summary:", a?.answer?.summary);
