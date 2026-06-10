// End-to-end test of MAP answer blocks through the real /api/chat endpoint,
// exactly like the UI uses it. Spends Claude budget (two questions). Covers BOTH
// marker sources:
//   1) GIS properties — markers must sit EXACTLY at the LCDA GIS coordinates
//      (system-of-record), proving server-side resolution, never model positions
//   2) geocoded pin — a non-property place (the LCDA office) must resolve through
//      the geocode tool (US Census primary / Nominatim fallback) into a verified
//      marker near Liberty County
// Run with the dev server up:  node scripts/test-map-e2e.mjs

import { readFileSync } from "node:fs";

const BASE = process.env.BASE || "http://localhost:3000";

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

// Shared checks for any map answer; returns the map blocks for scenario checks.
function commonChecks(r) {
  if (r.error) {
    assert(false, `endpoint error: ${r.error}`);
    return [];
  }
  const a = r.answer;
  assert(!!a, "an answer event arrived");
  assert(a?.verified === true, `answer is VERIFIED (got verified=${a?.verified}, data=${a?.data_availability})`);
  const ans = a?.answer;
  console.log(`\nsummary: ${ans?.summary}\n`);
  const maps = (ans?.blocks || []).filter((b) => b.type === "map");
  assert(maps.length >= 1, `answer contains a map block (blocks: ${(ans?.blocks || []).map((b) => b.type).join(", ") || "none"})`);
  for (const m of maps) {
    const rm = m.resolved_markers || [];
    assert(rm.length >= 1, `map "${m.title}" has server-resolved markers (${rm.length})`);
    assert(rm.every((x) => typeof x.lat === "number" && typeof x.lng === "number"), "every resolved marker has numeric lat/lng");
  }
  return maps;
}

const scenario = (label) => console.log(`\n${"=".repeat(72)}\n${label}\n${"=".repeat(72)}`);
const trail = (r) => { console.log("-- engine status trail --"); for (const s of r.statuses) console.log("   " + s); };

// ---- Scenario 1: GIS properties — coordinates must be the system-of-record's --

scenario("S1 — GIS markers: Show the active LCDA industrial sites in Midway on a map");
const r1 = await ask("Show the active LCDA industrial sites in Midway on a map");
trail(r1);
const maps1 = commonChecks(r1);
{
  const gis = JSON.parse(readFileSync("data/dataset/gis-properties.json", "utf8")).sites_and_buildings;
  const coordKey = (lat, lng) => `${lat},${lng}`;
  const gisCoords = new Map(gis.map((p) => [coordKey(p.latitude, p.longitude), p.name]));
  for (const m of maps1) {
    const rm = m.resolved_markers || [];
    const gisMarkers = rm.filter((x) => x.source === "LCDA GIS");
    assert(gisMarkers.length >= 1, `markers came from the LCDA GIS registry (${gisMarkers.length} of ${rm.length})`);
    for (const x of gisMarkers) {
      const hit = gisCoords.get(coordKey(x.lat, x.lng));
      assert(!!hit, `"${x.label}" sits EXACTLY at GIS coordinates${hit ? ` of "${hit}"` : ` — (${x.lat}, ${x.lng}) not in the GIS dataset!`}`);
    }
    console.log(`\n  mapped: ${rm.map((x) => `${x.label}${x.status ? ` [${x.status}]` : ""}`).join("; ")}`);
    if (m.source_note) console.log(`  source_note: ${m.source_note}`);
  }
  console.log(`\n  view it: ${BASE}/share/${r1.chat?.shareId}`);
}

// ---- Scenario 2: geocoded pin — a non-property place through the geocode tool --

scenario("S2 — geocoded pin: Where is the LCDA office located? Show it on a map.");
const r2 = await ask("Where is the LCDA office located? Show it on a map.");
trail(r2);
const maps2 = commonChecks(r2);
{
  // The office is NOT a GIS property: its pin can only exist via the geocode tool.
  const GEOCODERS = /US Census Bureau geocoder|OpenStreetMap Nominatim/;
  // Generous Liberty County area box — catches a wrong-city geocode, not GPS noise.
  const inArea = (x) => x.lat > 31.4 && x.lat < 32.2 && x.lng > -82.2 && x.lng < -81.0;
  const geoMarkers = maps2.flatMap((m) => (m.resolved_markers || []).filter((x) => GEOCODERS.test(x.source || "")));
  assert(geoMarkers.length >= 1, `at least one marker came from a geocoder (${geoMarkers.length}; sources: ${maps2.flatMap((m) => (m.resolved_markers || []).map((x) => x.source)).join(", ") || "none"})`);
  for (const x of geoMarkers) {
    assert(inArea(x), `"${x.label}" (${x.lat.toFixed(4)}, ${x.lng.toFixed(4)}) is in the Liberty County area — geocoded by ${x.source}`);
  }
  const submitLine = r2.statuses.find((s) => /VERIFIED on submit/.test(s));
  console.log(`\n  ${submitLine ? submitLine.replace(/^\[\w+\] /, "") : "(no submit line seen)"} — retries here would mean the address/zip number gate cost an attempt`);
  console.log(`  view it: ${BASE}/share/${r2.chat?.shareId}`);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
