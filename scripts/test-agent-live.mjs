// Drives the real /api/chat endpoint exactly like the UI, replaying the two
// messages that failed before. Spends Claude budget. Run with the dev server up:
//   node scripts/test-agent-live.mjs

const BASE = "http://localhost:3000";

async function ask(question, chatId) {
  let res;
  try {
    res = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, chatId }),
    });
  } catch (e) {
    return { error: `Could not reach the dev server at ${BASE} (${e.message}) — is it running? Start it with: npm run dev`, statuses: [] };
  }
  if (!res.ok) return { error: `HTTP ${res.status}: ${await res.text()}`, statuses: [] };

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out = { chat: null, answer: null, error: null, statuses: [] };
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
      if (ev.type === "status") out.statuses.push(`[${ev.level}] ${ev.text}`);
      else if (ev.type === "chat") out.chat = ev;
      else if (ev.type === "answer") out.answer = ev.answer;
      else if (ev.type === "error") out.error = ev.text;
    }
  }
  return out;
}

function printResult(label, r) {
  console.log(`\n${"=".repeat(72)}\n${label}\n${"=".repeat(72)}`);
  console.log("-- status trail --");
  for (const s of r.statuses) console.log("   " + s);
  if (r.error) return console.log("\nERROR:", r.error);
  const a = r.answer;
  if (!a) return console.log("\n(no answer event)");
  console.log(`\nverified: ${a.verified} | data: ${a.data_availability} | sources_used: ${(a.sources_used || []).join(", ") || "—"}`);
  const ans = a.answer;
  if (!ans) return console.log("(refused — no composed answer)");
  console.log("\nsummary:", ans.summary);
  if (ans.claims?.length) {
    console.log("claims:");
    for (const c of ans.claims) console.log(`   ${c.id} = ${c.value} ${c.unit || ""} [${c.grounding_id}]  ${c.label}`);
  }
  if (ans.blocks?.length) {
    console.log("blocks:");
    for (const b of ans.blocks)
      console.log(`   - ${b.type}${b.type === "chart" ? ` (${b.chart_type}: ${b.title})` : b.type === "table" ? ` (${b.title})` : b.type === "callout" ? ` (${b.variant})` : ""}`);
  }
  if (ans.data_gaps?.length) console.log("data_gaps:", ans.data_gaps.join("; "));
}

const r1 = await ask("How does Liberty County compare to nearby counties on income?");
printResult("Q1 (new chat): How does Liberty County compare to nearby counties on income?", r1);

const chatId = r1.chat?.chatId;
const r2 = await ask("the counties are chatham and bryan", chatId);
printResult("Q2 (same chat): the counties are chatham and bryan", r2);

console.log(`\nchatId=${chatId}  shareId=${r1.chat?.shareId}`);
