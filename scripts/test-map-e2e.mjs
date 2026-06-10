// End-to-end test of the MAP answer block through the real /api/chat endpoint,
// exactly like the UI uses it. Spends Claude budget (one question). Asserts:
//   - the agent produces a VERIFIED answer containing a map block
//   - resolved_markers were written SERVER-side (finalize → resolveMapMarkers)
//   - every LCDA GIS marker's lat/lng EXACTLY matches the GIS dataset (the
//     system-of-record) — coordinates cannot have come from the model
// Run with the dev server up:  node scripts/test-map-e2e.mjs

import { readFileSync } from "node:fs";

const BASE = process.env.BASE || "http://localhost:3000";
const QUESTION = "Show the active LCDA industrial sites in Midway on a map";

let pass = 0, fail = 0;
const assert = (ok, what) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`);
  return ok;
};

async function ask(question) {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question }),
  });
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

console.log(`Q: ${QUESTION}\n`);
const r = await ask(QUESTION);

console.log("-- engine status trail --");
for (const s of r.statuses) console.log("   " + s);
console.log("");

if (r.error) {
  assert(false, `endpoint error: ${r.error}`);
} else {
  const a = r.answer;
  assert(!!a, "an answer event arrived");
  assert(a?.verified === true, `answer is VERIFIED (got verified=${a?.verified}, data=${a?.data_availability})`);
  const ans = a?.answer;
  console.log(`\nsummary: ${ans?.summary}\n`);

  const maps = (ans?.blocks || []).filter((b) => b.type === "map");
  assert(maps.length >= 1, `answer contains a map block (blocks: ${(ans?.blocks || []).map((b) => b.type).join(", ") || "none"})`);

  // The GIS dataset is the system-of-record for property coordinates.
  const gis = JSON.parse(readFileSync("data/dataset/gis-properties.json", "utf8")).sites_and_buildings;
  const coordKey = (lat, lng) => `${lat},${lng}`;
  const gisCoords = new Map(gis.map((p) => [coordKey(p.latitude, p.longitude), p.name]));

  for (const m of maps) {
    const rm = m.resolved_markers || [];
    assert(rm.length >= 1, `map "${m.title}" has server-resolved markers (${rm.length})`);
    assert(rm.every((x) => typeof x.lat === "number" && typeof x.lng === "number"), "every resolved marker has numeric lat/lng");
    const gisMarkers = rm.filter((x) => x.source === "LCDA GIS");
    assert(gisMarkers.length >= 1, `markers came from the LCDA GIS registry (${gisMarkers.length} of ${rm.length})`);
    for (const x of gisMarkers) {
      const hit = gisCoords.get(coordKey(x.lat, x.lng));
      assert(!!hit, `"${x.label}" sits EXACTLY at GIS coordinates${hit ? ` of "${hit}"` : ` — (${x.lat}, ${x.lng}) not in the GIS dataset!`}`);
    }
    console.log(`\n  mapped: ${rm.map((x) => `${x.label}${x.status ? ` [${x.status}]` : ""}`).join("; ")}`);
    if (m.source_note) console.log(`  source_note: ${m.source_note}`);
  }

  if (ans?.claims?.length) {
    console.log("\nclaims:");
    for (const c of ans.claims) console.log(`   ${c.id} = ${c.value} ${c.unit || ""} [${c.grounding_id}]  ${c.label}`);
  }
  if (ans?.data_gaps?.length) console.log("data_gaps: " + ans.data_gaps.join("; "));
  console.log(`\nview it: ${BASE}/share/${r.chat?.shareId}  (chatId ${r.chat?.chatId})`);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
