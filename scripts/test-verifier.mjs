// Adversarial unit test of the accuracy GATE (lib/answer/verify.mjs) — no API,
// no model, deterministic. verifyAnswer is what guarantees "every number is
// grounded"; this proves it REJECTS each fabrication class and ACCEPTS valid
// answers (incl. the known false-positives that must NOT trip it). If anyone
// ever loosens a regex or breaks the value-match, this fails loudly.
// Run: node scripts/test-verifier.mjs

import { verifyAnswer } from "../lib/answer/verify.mjs";

let pass = 0, fail = 0;
const assert = (ok, what) => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`); return ok; };

// Shared valid fixtures.
const grounding = [
  { id: "g1", label: "Liberty — median household income", value: 59013, unit: "$", source: "census", source_name: "ACS B19013" },
  { id: "g2", label: "Liberty — population", value: 66826, unit: "", source: "census", source_name: "ACS B01003" },
];
const locations = [
  { id: "loc1", name: "Tradeport East Business Center", lat: 31.776, lng: -81.342, source: "LCDA GIS" },
  { id: "loc2", name: "No-Coords Place", lat: null, lng: null, source: "test" },
  { id: "loc3", name: "20,000 Industrial Building", lat: 31.79, lng: -81.64, source: "LCDA GIS" },
];
const areas = [
  { id: "a1", type: "county", geoid: "13179", name: "Liberty County, Georgia" },
  { id: "a2", type: "zcta", geoid: "31313", name: "ZCTA 31313" },
];
const cIncome = { id: "c1", label: "median household income", value: 59013, unit: "$", grounding_id: "g1" };
const cPop = { id: "c2", label: "population", value: 66826, unit: "", grounding_id: "g2" };
// A claim whose grounding has a null value (for the choropleth null-shade case).
const gNull = [...grounding, { id: "g9", label: "suppressed", value: null, source: "census", source_name: "t" }];
const cNull = { id: "c9", label: "suppressed", value: null, grounding_id: "g9" };

const verify = (composed, g = grounding, locs = locations, ar = areas) => verifyAnswer(composed, g, locs, ar);
const msgs = (r) => r.unsupported.join(" | ");
const A = (over = {}) => ({ summary: "See below.", blocks: [], claims: [cIncome], data_gaps: [], ...over });

console.log("== ACCEPT: valid answers and known false-positives ==");
assert(verify(A({ summary: "Median household income is {{c1}}." })).status === "verified", "valid single-claim answer verifies");
assert(verify(A({ summary: "Per ACS variable B19013_001E, income is {{c1}}.", })).status === "verified", "ACS variable code in prose does NOT trip the number gate");
assert(verify(A({ summary: "Income rose since 2019, then held steady." })).status === "verified", "a year + comma in prose verifies");
assert(verify({ summary: "Two sites shown.", blocks: [{ type: "map", title: "Sites", markers: [{ location_id: "loc3", label: "20,000 Industrial Building" }] }], claims: [], data_gaps: [] }).status === "verified", "tool-given name with digits as a marker label verifies (name exemption)");
assert(verify({ summary: "Income and population.", blocks: [
  { type: "chart", chart_type: "scatter", title: "Income vs population", points: [{ label: "Liberty", claim_id: "c1", x_claim_id: "c2" }] },
  { type: "table", title: "Figures", columns: ["Metric", "Value"], rows: [[{ text: "Median income" }, { claim_id: "c1" }]] },
  { type: "map", title: "Site", markers: [{ location_id: "loc1" }] },
  { type: "choropleth", title: "Income by area", areas: [{ area_id: "a1", claim_id: "c1" }, { area_id: "a2", claim_id: "c2" }] },
], claims: [cIncome, cPop], data_gaps: [] }).status === "verified", "valid multi-block answer (chart+table+map+choropleth) verifies");

console.log("\n== REJECT: number fabrication (the core guarantee) ==");
{
  const r = verify(A({ claims: [{ ...cIncome, value: 99999 }] }));
  assert(r.status === "failed" && /≠|value 99999/.test(msgs(r)), `claim value ≠ its grounding value: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ claims: [{ ...cIncome, grounding_id: "g404" }] }));
  assert(r.status === "failed" && /unknown grounding g404/.test(msgs(r)), `claim cites unknown grounding_id: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ summary: "Median household income is $59,013." }));
  assert(r.status === "failed" && /ungrounded number/.test(msgs(r)), `ungrounded $ figure in summary: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ summary: "Income data below.", blocks: [{ type: "text", text: "It rose 12.5% last year." }] }));
  assert(r.status === "failed" && /ungrounded number/.test(msgs(r)), `ungrounded % in a text block: "${r.unsupported[0]}"`);
}

console.log("\n== REJECT: figures in exhibit chrome (no token resolution there) ==");
{
  const r = verify(A({ summary: "x", blocks: [{ type: "chart", chart_type: "bar", title: "Top sites — $2.5M deals", points: [{ label: "A", claim_id: "c1" }] }] }));
  assert(r.status === "failed" && /title/.test(msgs(r)), `figure in a chart title: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ summary: "x", blocks: [{ type: "table", title: "T", columns: ["A", "B"], rows: [[{ text: "About 1,200 acres" }, { claim_id: "c1" }]] }] }));
  assert(r.status === "failed" && /text cell/.test(msgs(r)), `figure in a table text cell: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ summary: "x", blocks: [{ type: "map", title: "Sites", markers: [{ location_id: "loc1" }], source_note: "Totals $4,500." }] }));
  assert(r.status === "failed" && /source_note/.test(msgs(r)), `figure in a source_note: "${r.unsupported[0]}"`);
}
{
  // CSV column labels are scanned like titles — a figure there is rejected…
  const r = verify(A({ summary: "x", blocks: [{ type: "chart", chart_type: "bar", title: "Income", value_label: "Income ($2.5M avg)", points: [{ label: "A", claim_id: "c1" }] }] }));
  assert(r.status === "failed" && /value_label/.test(msgs(r)), `figure in a chart value_label: "${r.unsupported[0]}"`);
}
{
  // …but clean descriptive labels (incl. "Year") verify fine.
  const r = verify(A({ summary: "x", blocks: [{ type: "chart", chart_type: "bar", title: "Income by county", value_label: "Median household income", x_label: "County", series_label: "Year", points: [{ label: "A", claim_id: "c1" }] }] }));
  assert(r.status === "verified", `clean chart axis/column labels verify: "${r.unsupported.join("; ") || "ok"}"`);
}

console.log("\n== REJECT: block references to nonexistent claims ==");
{
  const r = verify(A({ summary: "x", blocks: [{ type: "chart", chart_type: "bar", title: "T", points: [{ label: "A", claim_id: "c404" }] }] }));
  assert(r.status === "failed" && /unknown claim c404/.test(msgs(r)), `chart point cites unknown claim: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ summary: "x", blocks: [{ type: "chart", chart_type: "scatter", title: "T", points: [{ label: "A", claim_id: "c1", x_claim_id: "c404" }] }] }));
  assert(r.status === "failed" && /unknown x-axis claim c404/.test(msgs(r)), `scatter cites unknown x_claim_id: "${r.unsupported[0]}"`);
}

console.log("\n== REJECT: invented map locations ==");
{
  const r = verify(A({ summary: "x", blocks: [{ type: "map", title: "T", markers: [{ location_id: "loc404" }] }] }));
  assert(r.status === "failed" && /unknown location loc404/.test(msgs(r)), `map marker on unregistered location: "${r.unsupported[0]}"`);
}
{
  const r = verify(A({ summary: "x", blocks: [{ type: "map", title: "T", markers: [{ location_id: "loc2" }] }] }));
  assert(r.status === "failed" && /no coordinates/.test(msgs(r)), `map marker on a coordinate-less location: "${r.unsupported[0]}"`);
}

console.log("\n== REJECT: invented / null-shaded choropleth areas ==");
{
  const r = verify(A({ summary: "x", blocks: [{ type: "choropleth", title: "T", areas: [{ area_id: "a404", claim_id: "c1" }] }] }));
  assert(r.status === "failed" && /unknown area a404/.test(msgs(r)), `choropleth on unregistered area: "${r.unsupported[0]}"`);
}
{
  const r = verifyAnswer(A({ summary: "x", blocks: [{ type: "choropleth", title: "T", areas: [{ area_id: "a1", claim_id: "c9" }] }], claims: [cIncome, cNull] }), gNull, locations, areas);
  assert(r.status === "failed" && /unavailable \(null\)/.test(msgs(r)), `choropleth area shaded by a null-valued claim: "${r.unsupported[0]}"`);
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
