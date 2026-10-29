// Renderer-robustness test — catches the AnswerView crash class (the refusal/null
// answer that 500'd the page) WITHOUT a new dependency. Seeds crafted result
// shapes into the dev DB, fetches each /share/<id> (the real server-rendered
// AnswerView path), and asserts the page renders (HTTP 200, not a 500 from an
// unhandled render throw). Cleans up every seeded chat afterward.
//
// Needs the dev server up; makes NO model/API calls. Run: node scripts/test-render.mjs

import { createChat, addAnswerMessage, deleteChat } from "../lib/db/index.mjs";

const BASE = process.env.BASE || "http://localhost:3000";
let pass = 0, fail = 0;
const assert = (ok, what) => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`); return ok; };

const grounding = [{ id: "g1", label: "income", value: 59013, unit: "$", source: "census", source_name: "ACS B19013", as_of: "2023", sourced: true }];
const claim = { id: "c1", label: "median household income", value: 59013, unit: "$", grounding_id: "g1" };

// The shapes most likely to crash a renderer — refusal/null and missing fields
// are the exact class of the bug that shipped; the rest exercise every block type.
const SHAPES = [
  { name: "refusal (answer: null)", result: { verified: false, verification: { status: "failed", unsupported: ["The model declined this request.", "A second check failed."] }, answer: null, grounding: [], sources_used: [], data_availability: "unavailable" } },
  { name: "verified, empty blocks/claims", result: { verified: true, verification: { status: "verified" }, answer: { summary: "A plain answer.", blocks: [], claims: [], data_gaps: [] }, grounding } },
  { name: "missing arrays entirely", result: { verified: true, answer: { summary: "Summary only, no arrays." }, grounding: [] } },
  { name: "null blocks & null claims", result: { verified: true, answer: { summary: "Nulls.", blocks: null, claims: null, data_gaps: null }, grounding: null } },
  { name: "all block types", result: {
    verified: true, verification: { status: "verified" }, grounding,
    answer: {
      summary: "Income is {{c1}}.",
      claims: [claim],
      data_gaps: ["something unavailable"],
      blocks: [
        { type: "text", text: "Extra paragraph referencing {{c1}}." },
        { type: "callout", variant: "warning", text: "A note." },
        { type: "chart", chart_type: "bar", title: "Income", points: [{ label: "Liberty", claim_id: "c1" }] },
        { type: "table", title: "Figures", columns: ["Metric", "Value"], rows: [[{ text: "Income" }, { claim_id: "c1" }]] },
        { type: "map", title: "Site", source_note: "LCDA GIS", resolved_markers: [{ label: "Tradeport East", lat: 31.776, lng: -81.342, source: "LCDA GIS", status: "Active", subtype: "Industrial" }] },
        { type: "choropleth", title: "Income by area", source_note: "ACS", legend: { min: 50000, max: 70000, unit: "$" }, resolved_areas: [{ label: "ZCTA 31313", name: "ZCTA 31313", geo_type: "zcta", geoid: "31313", value: 59013, unit: "$", t: 0.5, geometry: { type: "Polygon", coordinates: [[[-81.7, 31.8], [-81.6, 31.8], [-81.6, 31.9], [-81.7, 31.9], [-81.7, 31.8]]] } }] },
      ],
    },
  } },
  { name: "map block with empty resolved_markers", result: { verified: true, answer: { summary: "No pins.", claims: [], blocks: [{ type: "map", title: "Empty map", resolved_markers: [] }], data_gaps: [] }, grounding: [] } },
  { name: "unknown block type (forward-compat)", result: { verified: true, answer: { summary: "Future.", claims: [], blocks: [{ type: "timeline", title: "Unknown" }], data_gaps: [] }, grounding: [] } },
];

const created = [];
try {
  for (const s of SHAPES) {
    const chat = createChat(`render-test: ${s.name}`);
    created.push(chat.id);
    addAnswerMessage(chat.id, s.result);
    const res = await fetch(`${BASE}/share/${chat.share_id}`, { redirect: "manual" });
    const body = res.ok ? await res.text() : "";
    const renderOk = res.status === 200 && !/Application error|Internal Server Error/i.test(body);
    assert(renderOk, `renders without crashing — ${s.name} (HTTP ${res.status})`);
  }
} finally {
  let cleaned = 0, leaked = 0;
  for (const id of created) { try { if (deleteChat(id)) cleaned++; else leaked++; } catch { leaked++; } }
  console.log(`\ncleaned up ${cleaned} of ${created.length} seeded test chat(s)${leaked ? ` — WARNING: ${leaked} could not be deleted (left as render-test: chats).` : "."}`);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
