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

// ---- Scenario 3: zip choropleth — areas shaded by verified claims --------------

scenario("S3 — choropleth: Map median household income by zip code for 31313, 31320 and 31301");
const r3 = await ask("Map median household income by zip code for 31313, 31320 and 31301.");
trail(r3);
if (r3.error) {
  assert(false, `endpoint error: ${r3.error}`);
} else {
  const a = r3.answer;
  assert(a?.verified === true, `answer is VERIFIED (got verified=${a?.verified}, data=${a?.data_availability})`);
  const ans = a?.answer;
  console.log(`\nsummary: ${ans?.summary}\n`);
  const chs = (ans?.blocks || []).filter((b) => b.type === "choropleth");
  assert(chs.length >= 1, `answer contains a choropleth block (blocks: ${(ans?.blocks || []).map((b) => b.type).join(", ") || "none"})`);
  for (const ch of chs) {
    const ra = ch.resolved_areas || [];
    assert(ra.length >= 2, `choropleth "${ch.title}" has server-resolved areas (${ra.length})`);
    assert(ra.every((x) => x.geometry && (x.geometry.type === "Polygon" || x.geometry.type === "MultiPolygon")), `every area carries real boundary geometry (${ra.map((x) => x.geometry?.type).join(", ")})`);
    assert(ra.every((x) => typeof x.t === "number" && x.t >= 0 && x.t <= 1 && typeof x.value === "number"), "every area has a verified value and a normalized shade t∈[0,1]");
    assert(ch.legend && ch.legend.min < ch.legend.max, `legend spans the value range (${ch.legend?.min}–${ch.legend?.max} ${ch.legend?.unit || ""})`);
    const zctaNoted = /ZCTA|ZIP-code area/i.test(`${ch.source_note || ""} ${ans?.summary || ""}`);
    assert(zctaNoted, "the ZCTA≈ZIP caveat is stated (source_note or summary)");
    console.log(`\n  shaded: ${ra.map((x) => `${x.label} (t=${x.t.toFixed(2)})`).join("; ")}`);
  }
  console.log(`  view it: ${BASE}/share/${r3.chat?.shareId}`);
}

// ---- Scenario 4: multi-series chart — one line per place ----------------------

scenario("S4 — multi-series: How has median household income changed since 2019 in Liberty, Chatham and Bryan counties?");
const r4 = await ask("How has median household income changed since 2019 in Liberty, Chatham and Bryan counties?");
trail(r4);
if (r4.error) {
  assert(false, `endpoint error: ${r4.error}`);
} else {
  const a = r4.answer;
  assert(a?.verified === true, `answer is VERIFIED (got verified=${a?.verified}, data=${a?.data_availability})`);
  const ans = a?.answer;
  console.log(`\nsummary: ${ans?.summary}\n`);
  const lines = (ans?.blocks || []).filter((b) => b.type === "chart" && b.chart_type === "line");
  assert(lines.length >= 1, `answer contains a line chart (blocks: ${(ans?.blocks || []).map((b) => b.type + (b.chart_type ? `:${b.chart_type}` : "")).join(", ") || "none"})`);
  const allSeries = new Set(lines.flatMap((b) => (b.points || []).map((p) => p.series).filter(Boolean)));
  assert(allSeries.size >= 3, `ONE chart carries all three counties as series (${[...allSeries].join("; ") || "no series tags"})`);
  assert(lines.length === 1, `a single multi-series chart, not one chart per county (${lines.length} line chart(s))`);
  console.log(`  view it: ${BASE}/share/${r4.chat?.shareId}`);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
