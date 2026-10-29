// Verifies the map answer-block chain WITHOUT Claude (no spend):
//   1) get_lcda_fact sites_and_buildings registers a location_id per property
//      (and a non-matching filter observably returns zero — the failure mode of
//      a bad query is "count: 0", never a crash or a silent empty map)
//   2) geocode resolves an address via the US Census geocoder, a landmark via
//      the Nominatim fallback, and REFUSES an unresolvable place
//   3) verifyAnswer passes a map that references registered location ids and
//      fails unknown / coordinate-less ids with a plain-English reason
// resolveMapMarkers + finalize (server-side coordinate resolution) are private
// to agent.mjs and are exercised by the live end-to-end test instead.
// Hits the free Census/OSM geocoders + the local dataset. Run with the usual:
//   node --env-file=.env scripts/test-map-chain.mjs

import { executeTool, loadDataset } from "../lib/answer/tools.mjs";
import { validateComposed } from "../lib/answer/schema.mjs";
import { verifyAnswer } from "../lib/answer/verify.mjs";
import { answerQuestionAgentic } from "../lib/answer/agent.mjs"; // import-only: catches syntax/wiring errors

let pass = 0, fail = 0;
const assert = (ok, what) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`);
  return ok;
};
const log = { info: (m) => console.log("    ·", m), warn: (m) => console.log("    !", m), step: (m) => console.log("    →", m), ok: (m) => console.log("    ✓", m), error: (m) => console.log("    ✗", m) };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // Nominatim politeness: ≤1 req/sec

// The same registries agent.mjs builds per question.
const grounding = [];
let gN = 0;
const ground = (d) => { const id = `g${++gN}`; grounding.push({ id, ...d }); return id; };
const locations = [];
let locN = 0;
const location = (l) => { const id = `loc${++locN}`; locations.push({ id, ...l }); return id; };
const ctx = { ground, location, dataset: loadDataset(), log };

// ---- 1) sites_and_buildings → location registry -------------------------------

console.log("\n== get_lcda_fact sites_and_buildings: query 'Tradeport' (should match) ==");
const t = await executeTool("get_lcda_fact", { category: "sites_and_buildings", query: "Tradeport" }, ctx);
assert(t.count > 0, `matched ${t.count} propert${t.count === 1 ? "y" : "ies"} (a good query matches; the earlier zero-property test was a filter miss, not a bug)`);
assert(t.items.every((i) => i.location_id), `every matched property carries a location_id (${t.items.map((i) => i.location_id).join(", ")})`);
const afterMatch = locations.length;
assert(afterMatch === t.count, `registry holds exactly the ${t.count} matched properties`);
assert(locations.every((l) => typeof l.lat === "number" && typeof l.lng === "number" && l.source === "LCDA GIS"), "every registered location has numeric lat/lng and source 'LCDA GIS'");

console.log("\n== get_lcda_fact sites_and_buildings: query 'qqq-no-match' (zero-match must be observable) ==");
const z = await executeTool("get_lcda_fact", { category: "sites_and_buildings", query: "qqq-no-match" }, ctx);
assert(z.count === 0 && z.items.length === 0, "non-matching filter returns count:0 with empty items (visible, not a crash)");
assert(locations.length === afterMatch, "zero-match registers no locations");

console.log("\n== get_lcda_fact sites_and_buildings: no filter (full inventory) ==");
const all = await executeTool("get_lcda_fact", { category: "sites_and_buildings" }, ctx);
assert(all.count > 0 && all.count === all.items.length, `unfiltered call returns the full GIS inventory; count matches items (${all.count})`); // derive from the data, not a hardcoded 13
assert(all.items.every((i) => i.location_id), `all ${all.count} carry a location_id (all have coordinates in the GIS data)`);

// ---- 2) geocode: Census primary, Nominatim fallback, refusal ------------------

console.log("\n== geocode: street address (expect US Census geocoder) ==");
const beforeGeo = locations.length;
const ga = await executeTool("geocode", { place: "425 W. Oglethorpe Highway, Hinesville, GA 31313" }, ctx);
assert(!ga.error && ga.location_id, `LCDA office address resolved (${ga.matched || "no match"})`);
console.log(`  (observed geocoder: ${ga.source}${ga.source === "US Census Bureau geocoder" ? " — primary Census, as expected" : " — NOTE: not the Census primary; upstream may have changed"})`); // observation, not an assert — don't fail the suite on a live-source change

await sleep(1200);
console.log("\n== geocode: landmark (expect Nominatim fallback) ==");
const gl = await executeTool("geocode", { place: "Georgia Ports Authority, Savannah" }, ctx);
assert(!gl.error && gl.location_id, `landmark resolved (${(gl.matched || "no match").slice(0, 70)}…)`);
console.log(`  (observed geocoder: ${gl.source}${gl.source === "OpenStreetMap Nominatim" ? " — Nominatim fallback, as expected" : " — NOTE: not Nominatim; upstream may have changed"})`); // observation, not an assert

await sleep(1200);
console.log("\n== geocode: unresolvable place (must refuse, not guess) ==");
const gb = await executeTool("geocode", { place: "xyzzyfrobnitz quarry, nowhereville" }, ctx);
assert(gb.error && /could not resolve/i.test(gb.error), "returns a plain-English error telling the model NOT to place a pin");
assert(locations.length === beforeGeo + 2, "the unresolvable place registered NO location (only the 2 successes did)");

console.log("\n== geocode: guard rails ==");
const ge = await executeTool("geocode", { place: "  " }, ctx);
assert(ge.error && /non-empty/.test(ge.error), "empty place → actionable error");
const gn = await executeTool("geocode", { place: "Savannah, GA" }, { log }); // ctx without location registry
assert(gn.error && /not supported/.test(gn.error), "context without a location registry → clear 'not supported' error (legacy compose path can't half-work)");

// ---- 3) verifier: maps verified like numbers ----------------------------------

const locA = locations[0].id, locB = locations[1].id;

console.log("\n== verifyAnswer: map referencing registered locations (must verify) ==");
const goodAnswer = {
  summary: "The matched Tradeport properties are shown on the map below.",
  blocks: [{ type: "map", title: "Tradeport properties", markers: [{ location_id: locA }, { location_id: locB, label: "Override label" }], source_note: "LCDA GIS" }],
  claims: [],
  data_gaps: [],
};
const vg = validateComposed(goodAnswer);
assert(vg.ok, `map block passes the answer schema (${vg.errors.join("; ") || "no errors"})`);
const rg = verifyAnswer(vg.data, grounding, locations);
assert(rg.status === "verified", `map answer verifies (${rg.checks.length} checks: ${rg.checks.map((c) => c.msg).join(" | ")})`);

console.log("\n== verifyAnswer: unknown location id (must fail with a plain-English reason) ==");
const badAnswer = { ...goodAnswer, blocks: [{ type: "map", title: "Bad map", markers: [{ location_id: "loc999" }] }] };
const rb = verifyAnswer(validateComposed(badAnswer).data, grounding, locations);
assert(rb.status === "failed", "unknown location_id fails verification");
assert(rb.failures.some((f) => /unknown location loc999/.test(f.msg)), `failure says WHICH id and WHY: "${rb.failures[0]?.msg}"`);

console.log("\n== verifyAnswer: registered location WITHOUT coordinates (must fail) ==");
const noCoordId = location({ name: "No-Coords Place", lat: null, lng: null, source: "test fixture" });
const rn = verifyAnswer(validateComposed({ ...goodAnswer, blocks: [{ type: "map", title: "No coords", markers: [{ location_id: noCoordId }] }] }).data, grounding, locations);
assert(rn.status === "failed" && rn.failures.some((f) => /no coordinates/.test(f.msg)), `coordinate-less location fails: "${rn.failures[0]?.msg}"`);

console.log("\n== schema: map block requires at least one marker ==");
const vempty = validateComposed({ ...goodAnswer, blocks: [{ type: "map", title: "Empty", markers: [] }] });
assert(!vempty.ok, `empty markers rejected by schema (${vempty.errors.join("; ")})`);

// ---- 4) the number gate on exhibit chrome (titles, labels, source notes) ------
// And two false-positive fixes the identifier-aware scan brings to prose.

const mkAnswer = (blocks, { claims = [], summary = "See the exhibit below." } = {}) => {
  const v = validateComposed({ summary, blocks, claims, data_gaps: [] });
  if (!v.ok) throw new Error("test fixture failed the schema: " + v.errors.join("; "));
  return v.data;
};
const testAreas = []; // choropleth area registry (filled in the choropleth section)
const verify = (blocks, opts) => verifyAnswer(mkAnswer(blocks, opts), grounding, locations, testAreas);
const failMsgs = (r) => r.failures.map((f) => f.msg).join(" | ");

console.log("\n== prose: identifier codes and year-comma must NOT false-fail ==");
const gIncome = ground({ label: "Liberty — median household income", value: 59013, source: "census", source_name: "test fixture" });
const rAcs = verify([], { claims: [{ id: "c1", label: "median household income", value: 59013, grounding_id: gIncome }], summary: "Median household income (ACS variable B19013_001E) is {{c1}}." });
assert(rAcs.status === "verified", `naming an ACS variable code in prose passes — "B19013" is an identifier, not a figure (was a latent false positive)`);
const rYear = verify([], { summary: "Income rose steadily since 2019, then dipped." });
assert(rYear.status === "verified", `"since 2019," passes — a year followed by punctuation no longer swallows the comma (was a latent false positive)`);
const rName = verify([], { summary: 'The property "20,000 Industrial Building" is currently active.' });
assert(rName.status === "verified", "a tool-registered property name with figures in it may be quoted verbatim in prose");

console.log("\n== map marker labels: figures fail, names and small counts pass ==");
const rBadLabel = verify([{ type: "map", title: "Selected sites", markers: [{ location_id: locA, label: "Tradeport East ($2.5M)" }] }]);
assert(rBadLabel.status === "failed", "marker label with $2.5M fails verification");
assert(/marker label/.test(failMsgs(rBadLabel)) && /no claim binding/.test(failMsgs(rBadLabel)), `failure says WHERE and WHAT TO DO: "${rBadLabel.failures[0]?.msg}"`);
const rOkLabel = verify([{ type: "map", title: "Selected sites", markers: [{ location_id: locA, label: "Tradeport East BC (678 ac)" }] }]);
assert(rOkLabel.status === "verified", "marker label with a bare small count (678 ac) passes — same allowance as prose");
const bldg = locations.find((l) => l.name === "20,000 Industrial Building");
if (!bldg) {
  console.log("  (skipping name-exemption check — no property named '20,000 Industrial Building' in the current data)");
} else {
  const rNameLabel = verify([{ type: "map", title: "Hinesville buildings", markers: [{ location_id: bldg.id, label: "20,000 Industrial Building" }] }]);
  assert(rNameLabel.status === "verified", "marker label that IS the tool-given property name passes (name exemption)");
}

console.log("\n== titles and source notes ==");
const rBadTitle = verify([{ type: "map", title: "Sites within 12.5 miles of the port", markers: [{ location_id: locA }] }]);
assert(rBadTitle.status === "failed" && /title/.test(failMsgs(rBadTitle)), `decimal in a map title fails: "${rBadTitle.failures[0]?.msg}"`);
const gU1 = ground({ label: "unemployment 2015", value: 6.8, source: "bls", source_name: "test fixture" });
const gU2 = ground({ label: "unemployment 2023", value: 3.9, source: "bls", source_name: "test fixture" });
const rChart = verify(
  [{ type: "chart", chart_type: "line", title: "Unemployment rate 2015–2023", points: [{ label: "2015", claim_id: "c10" }, { label: "2023", claim_id: "c11" }] }],
  { claims: [{ id: "c10", label: "unemployment 2015", value: 6.8, unit: "%", grounding_id: gU1 }, { id: "c11", label: "unemployment 2023", value: 3.9, unit: "%", grounding_id: gU2 }] },
);
assert(rChart.status === "verified", "chart with a year-range title and year point labels passes (years are fine)");
const rBadNote = verify([{ type: "map", title: "Selected sites", markers: [{ location_id: locA }], source_note: "Acreage totals $4,500 across sites." }]);
assert(rBadNote.status === "failed" && /source_note/.test(failMsgs(rBadNote)), `dollar figure in a source_note fails: "${rBadNote.failures[0]?.msg}"`);
const rOkNote = verify([{ type: "map", title: "Selected sites", markers: [{ location_id: locA }], source_note: "HUD FMR, FY2025 (40th percentile)." }]);
assert(rOkNote.status === "verified", "source_note with FY2025 and a small count passes (identifiers and years are fine)");

console.log("\n== table text cells ==");
const rBadCell = verify([{ type: "table", title: "Sites", columns: ["Property", "Size"], rows: [[{ text: "Coffer South" }, { text: "About 1,200 acres" }]] }]);
assert(rBadCell.status === "failed" && /text cell/.test(failMsgs(rBadCell)), `comma-thousands figure in a table text cell fails: "${rBadCell.failures[0]?.msg}"`);
const rNameCell = verify([{ type: "table", title: "Hinesville buildings", columns: ["Property", "Status"], rows: [[{ text: "28,000 SF Building in Hinesville Technology Park" }, { text: "Active" }]] }]);
assert(rNameCell.status === "verified", "table text cell holding a tool-given property name passes (name exemption)");

// ---- 5) choropleth blocks: areas verified like markers AND numbers --------------

console.log("\n== choropleth: registered areas + valid claims verify ==");
// Fixture provenance (CLAUDE.md "No fabricated data"): the real place names are
// needed to exercise the registered-name exemptions; the income values were
// live-observed from ACS 5-year 2023 B19013_001E on 2026-06-11 (regenerate via
// scripts/test-zcta.mjs). The values' truth is irrelevant to these checks.
testAreas.push({ id: "a1", type: "zcta", geoid: "31313", name: "ZCTA 31313" });
testAreas.push({ id: "a2", type: "zcta", geoid: "31320", name: "ZCTA 31320" });
testAreas.push({ id: "a3", type: "county", geoid: "13179", name: "Liberty County, Georgia" });
const gZ1 = ground({ label: "ZCTA 31313 — median household income", value: 59443, source: "census", source_name: "test fixture" });
const gZ2 = ground({ label: "ZCTA 31320 — median household income", value: 68958, source: "census", source_name: "test fixture" });
const chClaims = [
  { id: "c20", label: "ZCTA 31313 income", value: 59443, unit: "$", grounding_id: gZ1 },
  { id: "c21", label: "ZCTA 31320 income", value: 68958, unit: "$", grounding_id: gZ2 },
];
const rCh = verify(
  [{ type: "choropleth", title: "Median household income by ZIP-code area", areas: [{ area_id: "a1", claim_id: "c20" }, { area_id: "a2", claim_id: "c21", label: "ZCTA 31320" }], source_note: "ZCTAs approximate ZIP areas (ACS 5-year)." }],
  { claims: chClaims },
);
assert(rCh.status === "verified", `choropleth with registered areas + claims verifies (${failMsgs(rCh) || "all checks passed"})`);

console.log("\n== choropleth: unknown area id fails with a plain-English reason ==");
const rChBad = verify([{ type: "choropleth", title: "Bad areas", areas: [{ area_id: "a999", claim_id: "c20" }] }], { claims: chClaims });
assert(rChBad.status === "failed" && /unknown area a999/.test(failMsgs(rChBad)), `says WHICH id and WHY: "${rChBad.failures[0]?.msg}"`);

console.log("\n== choropleth: claim with a null value cannot shade an area ==");
const gNull = ground({ label: "ZCTA 31313 — suppressed metric", value: null, source: "census", source_name: "test fixture" });
const rChNull = verify(
  [{ type: "choropleth", title: "Null shade", areas: [{ area_id: "a1", claim_id: "c22" }] }],
  { claims: [...chClaims, { id: "c22", label: "suppressed", value: null, grounding_id: gNull }] },
);
assert(rChNull.status === "failed" && /unavailable \(null\)/.test(failMsgs(rChNull)), `null-valued claim rejected: "${rChNull.failures[0]?.msg}"`);

console.log("\n== choropleth: area names are tool truth (chrome + prose exemptions) ==");
const rChName = verify(
  [{ type: "choropleth", title: "Income by area", areas: [{ area_id: "a1", claim_id: "c20", label: "ZCTA 31313" }] }],
  { claims: chClaims, summary: "Within ZCTA 31313 the median income is {{c20}}." },
);
assert(rChName.status === "verified", `"ZCTA 31313" passes as an area label AND in prose (registered-name exemption)`);
const rChFig = verify(
  [{ type: "choropleth", title: "Income by area", areas: [{ area_id: "a1", claim_id: "c20", label: "Hinesville area ($59,443)" }] }],
  { claims: chClaims },
);
assert(rChFig.status === "failed" && /area label/.test(failMsgs(rChFig)), `a figure in a custom area label still fails: "${rChFig.failures[0]?.msg}"`);

console.log("\n== charts: scatter x-axis claims are verified too ==");
const rXc = verify(
  [{ type: "chart", chart_type: "scatter", title: "Income vs size", points: [{ label: "ZCTA 31313", claim_id: "c20", x_claim_id: "c999" }] }],
  { claims: chClaims },
);
assert(rXc.status === "failed" && /unknown x-axis claim c999/.test(failMsgs(rXc)), `unknown x_claim_id fails: "${rXc.failures[0]?.msg}"`);
const rXok = verify(
  [{ type: "chart", chart_type: "scatter", title: "Income vs income", points: [{ label: "ZCTA 31313", claim_id: "c20", x_claim_id: "c21" }] }],
  { claims: chClaims },
);
assert(rXok.status === "verified", "scatter with two real claims per point verifies");

console.log("\n== schema: choropleth requires at least one area ==");
const vEmptyCh = validateComposed({ summary: "x", blocks: [{ type: "choropleth", title: "Empty", areas: [] }], claims: [], data_gaps: [] });
assert(!vEmptyCh.ok, `empty areas rejected by schema (${vEmptyCh.errors.join("; ")})`);

// ---- wrap-up -------------------------------------------------------------------

console.log(`\nagent.mjs import → ${typeof answerQuestionAgentic} (wiring intact)`);
console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above for what to check" : ""}`);
process.exitCode = fail ? 1 : 0;
