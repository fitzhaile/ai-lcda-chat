// Offline check of ZIP-level (ZCTA) Census geography — hits the real Census API
// (keyed, free), NO Claude. Verifies:
//   - census_fetch mixes counties and zips in one call; zips come back labeled
//     ZCTA with geo identity (geo_type/geoid) and an area_id when areas exist
//   - a bad zip and a PO-box-style zip fail with plain-English reasons
//   - census_timeseries for a zip crosses the 2019/2020 geography-form boundary
//     (modern no-in= form vs older in=state form) without fabricating gaps
// Run: node --env-file=.env scripts/test-zcta.mjs

import { executeTool, loadDataset } from "../lib/answer/tools.mjs";

let pass = 0, fail = 0;
const assert = (ok, what) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`);
  return ok;
};
const log = { info: (m) => console.log("    ·", m), warn: (m) => console.log("    !", m), step: (m) => console.log("    →", m), ok: (m) => console.log("    ✓", m), error: (m) => console.log("    ✗", m) };

const grounding = [];
let gN = 0;
const ground = (d) => { const id = `g${++gN}`; grounding.push({ id, ...d }); return id; };
const areas = [];
let aN = 0;
const area = (a) => { const id = `a${++aN}`; areas.push({ id, ...a }); return id; };
const ctx = { ground, area, dataset: loadDataset(), log };

console.log("== census_fetch: median household income for Liberty County + Hinesville/Midway zips ==");
const f = await executeTool("census_fetch", { variables: ["B19013_001E"], counties: ["Liberty"], zips: ["31313", "31320"] }, ctx);
const ok31313 = f.results.find((r) => r.zcta === "31313");
const ok31320 = f.results.find((r) => r.zcta === "31320");
const okCounty = f.results.find((r) => r.county?.startsWith("Liberty County"));
assert(okCounty?.values?.[0]?.value > 0, `county row still works (Liberty County = ${okCounty?.values?.[0]?.value})`);
assert(ok31313?.values?.[0]?.value > 0, `zip 31313 (Hinesville) returns a ZCTA value (${ok31313?.values?.[0]?.value})`);
assert(ok31320?.values?.[0]?.value > 0, `zip 31320 (Midway) returns a ZCTA value (${ok31320?.values?.[0]?.value})`);
assert(ok31313?.place === "ZCTA 31313", `zip rows are labeled ZCTA (place = "${ok31313?.place}")`);
assert(/ZCTA level/.test(grounding.find((g) => g.label.startsWith("ZCTA 31313"))?.source_name || ""), "grounding source_name marks ZCTA level");
assert(okCounty?.area_id && ok31313?.area_id, `every place got an area_id for choropleths (${okCounty?.area_id}, ${ok31313?.area_id})`);
assert(areas.length === 3 && areas.every((a) => a.geoid && a.type), `area registry holds 3 areas with geo identity (${areas.map((a) => `${a.type}:${a.geoid}`).join(", ")})`);

console.log("\n== census_fetch: bad zips fail with plain-English reasons ==");
const bad = await executeTool("census_fetch", { variables: ["B19013_001E"], zips: ["1234", "99999"] }, ctx);
const r1234 = bad.results.find((r) => r.zcta === "1234" || r.place === "ZCTA 1234");
const r99999 = bad.results.find((r) => r.zcta === "99999" || r.place === "ZCTA 99999");
assert(r1234?.available === false && /5-digit/.test(r1234?.reason || ""), `"1234" rejected: ${r1234?.reason}`);
assert(r99999?.available === false && /ZCTA|ZIP/.test(r99999?.reason || ""), `"99999" (no such ZCTA) explained: ${r99999?.reason}`);

console.log("\n== census_timeseries: zip 31313 across the 2019/2020 geography-form boundary ==");
const s = await executeTool("census_timeseries", { variable: "B19013_001E", zips: ["31313"], start_year: 2018, end_year: 2022 }, ctx);
const zser = s.series?.["ZCTA 31313"] || [];
const years = zser.map((p) => p.year);
assert(zser.length >= 4, `ZCTA series spans the boundary (years: ${years.join(", ")}; gaps: [${(s.gaps || []).join(", ")}])`);
assert(years.includes(2019) && years.includes(2020), "both an old-form year (2019) and a modern-form year (2020) returned data");
assert(/ZCTA/.test(s.note || ""), "note explains ZCTA labeling");
assert(zser.every((p) => p.grounding_id && p.value > 0), "every year-point is grounded");

console.log("\n== census_timeseries: acs1 + zips forces 5-year, loudly ==");
const s1 = await executeTool("census_timeseries", { variable: "B19013_001E", zips: ["31313"], product: "acs1", start_year: 2021, end_year: 2022 }, ctx);
assert(s1.product === "acs5" && /forced 5-year/.test(s1.note || ""), `product fell back to acs5 with an explicit note`);

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
