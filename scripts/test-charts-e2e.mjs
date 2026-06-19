// Live end-to-end test of the ADVANCED chart shapes through the real /api/chat
// endpoint (separate from test-map-e2e.mjs so the map regression run stays cheap).
// Spends Claude budget (two questions):
//   S1 dual-axis line — two metrics with different units on ONE chart
//   S2 scatter — two metrics per place, x from one claim, y from another
// Run with the dev server up:  node scripts/test-charts-e2e.mjs

const BASE = process.env.BASE || "http://localhost:3000";

let pass = 0, fail = 0;
const assert = (ok, what) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`);
  return ok;
};

async function ask(question) {
  let res;
  try {
    res = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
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

const scenario = (label) => console.log(`\n${"=".repeat(72)}\n${label}\n${"=".repeat(72)}`);
const trail = (r) => { console.log("-- engine status trail --"); for (const s of r.statuses) console.log("   " + s); };

// ---- S1: dual-axis — income ($) and unemployment (%) on one chart -------------

scenario("S1 — dual-axis: Chart Liberty County's median household income and unemployment rate trends since 2019 on one chart");
const r1 = await ask("Chart Liberty County's median household income and unemployment rate trends since 2019 on one chart.");
trail(r1);
if (r1.error) {
  assert(false, `endpoint error: ${r1.error}`);
} else {
  const a = r1.answer;
  assert(a?.verified === true, `answer is VERIFIED (got verified=${a?.verified}, data=${a?.data_availability})`);
  const ans = a?.answer;
  console.log(`\nsummary: ${ans?.summary}\n`);
  const byId = new Map((ans?.claims || []).map((c) => [c.id, c]));
  const lines = (ans?.blocks || []).filter((b) => b.type === "chart" && b.chart_type === "line");
  assert(lines.length === 1, `ONE line chart (blocks: ${(ans?.blocks || []).map((b) => b.type + (b.chart_type ? `:${b.chart_type}` : "")).join(", ")})`);
  const ch = lines[0];
  const seriesNames = [...new Set((ch?.points || []).map((p) => p.series).filter(Boolean))];
  assert(seriesNames.length === 2, `two metric series on it (${seriesNames.join("; ") || "none"})`);
  const units = [...new Set((ch?.points || []).map((p) => byId.get(p.claim_id)?.unit).filter(Boolean))];
  assert(units.length === 2, `the series carry two different units → dual-axis (${units.join(", ")})`);
  console.log(`  view it: ${BASE}/share/${r1.chat?.shareId}`);
}

// ---- S2: scatter — income (y) vs population (x) per county --------------------

scenario("S2 — scatter: For Liberty, Chatham, Bryan, Long and McIntosh counties, plot median household income against total population as a scatter chart");
const r2 = await ask("For Liberty, Chatham, Bryan, Long and McIntosh counties, plot median household income against total population as a scatter chart.");
trail(r2);
if (r2.error) {
  assert(false, `endpoint error: ${r2.error}`);
} else {
  const a = r2.answer;
  assert(a?.verified === true, `answer is VERIFIED (got verified=${a?.verified}, data=${a?.data_availability})`);
  const ans = a?.answer;
  console.log(`\nsummary: ${ans?.summary}\n`);
  const byId = new Map((ans?.claims || []).map((c) => [c.id, c]));
  const scs = (ans?.blocks || []).filter((b) => b.type === "chart" && b.chart_type === "scatter");
  assert(scs.length >= 1, `answer contains a scatter chart (blocks: ${(ans?.blocks || []).map((b) => b.type + (b.chart_type ? `:${b.chart_type}` : "")).join(", ")})`);
  const pts = scs[0]?.points || [];
  assert(pts.length >= 5, `one point per county (${pts.length})`);
  assert(pts.every((p) => p.x_claim_id && byId.has(p.x_claim_id) && byId.has(p.claim_id)), "every point carries TWO verified claims (x and y)");
  const xUnits = [...new Set(pts.map((p) => byId.get(p.x_claim_id)?.label || ""))];
  console.log(`  points: ${pts.map((p) => p.label).join("; ")}`);
  console.log(`  view it: ${BASE}/share/${r2.chat?.shareId}`);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
