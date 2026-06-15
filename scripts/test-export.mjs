// Offline checks for the chart export helpers (pure, no DOM, no network):
// chartToCSV builds correct adaptive columns + RFC-4180 escaping + RAW numeric
// values, and safeFilename sanitizes titles. The PNG path is browser-only and is
// verified in the browser, not here.
//
// DATA RULE (CLAUDE.md): all values below are DELIBERATELY SYNTHETIC ("Alpha
// County", round numbers) — structure inputs, never real data.
//
// Run: node scripts/test-export.mjs

import { chartToCSV, safeFilename } from "../lib/export/chart-export.mjs";

let pass = 0, fail = 0;
const assert = (ok, what) => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`); return ok; };
const lines = (csv) => csv.split("\r\n");

console.log("== simple single-series ==");
const simple = chartToCSV([
  { label: "Alpha County", value: 120, unit: "$" },
  { label: "Beta County", value: 200, unit: "$" },
]);
assert(lines(simple)[0] === "Label,Value,Unit", `header is Label,Value,Unit ("${lines(simple)[0]}")`);
assert(lines(simple)[1] === "Alpha County,120,$", `raw numeric value, no formatting ("${lines(simple)[1]}")`);
assert(lines(simple).length === 3, "header + one row per point");

console.log("\n== multi-series adds a Series column; year labels → 'Year' ==");
const multi = chartToCSV([
  { label: "2021", series: "Alpha County", value: 100, unit: "$" },
  { label: "2021", series: "Beta County", value: 200, unit: "$" },
]);
assert(lines(multi)[0] === "Year,Series,Value,Unit", `header includes Series, year labels auto-named "Year" ("${lines(multi)[0]}")`);
assert(lines(multi)[1] === "2021,Alpha County,100,$", "series value lands in its column");

console.log("\n== scatter adds X value / X unit ==");
const scatter = chartToCSV([
  { label: "P1", value: 100, unit: "$", x_value: 1000, x_unit: "people" },
]);
assert(lines(scatter)[0] === "Label,X value,X unit,Value,Unit", `header includes X columns ("${lines(scatter)[0]}")`);
assert(lines(scatter)[1] === "P1,1000,people,100,$", "x and y land in their columns, raw");

console.log("\n== RFC-4180 escaping ==");
const esc = chartToCSV([
  { label: "Sales, Q1", value: 5, unit: "" },
  { label: 'He said "hi"', value: 6, unit: "" },
]);
assert(lines(esc)[1] === '"Sales, Q1",5,', "a label with a comma is quoted");
assert(lines(esc)[2] === '"He said ""hi""",6,', "a label with quotes is quoted and doubled");
assert(lines(esc)[1].endsWith(",5,"), "a missing unit is an empty trailing cell");

console.log("\n== semantic column labels (Path B) + fallbacks ==");
const labeled = chartToCSV(
  [{ label: "Liberty", series: "Alpha", value: 59013, unit: "$" }],
  { xLabel: "County", seriesLabel: "Region", valueLabel: "Median Household Income" },
);
assert(lines(labeled)[0] === "County,Region,Median Household Income,Unit", `explicit labels become headers ("${lines(labeled)[0]}")`);
const titled = chartToCSV([{ label: "Liberty County", value: 59013, unit: "$" }], { title: "Median household income" });
assert(lines(titled)[0] === "Label,Median household income,Unit", `value column falls back to the chart title ("${lines(titled)[0]}")`);
const yearAuto = chartToCSV([{ label: "2021", value: 4, unit: "%" }, { label: "2022", value: 3, unit: "%" }]);
assert(lines(yearAuto)[0] === "Year,Value,Unit", `all-year labels auto-name the column "Year" ("${lines(yearAuto)[0]}")`);
const placeAuto = chartToCSV([{ label: "Liberty County", value: 1, unit: "" }]);
assert(lines(placeAuto)[0] === "Label,Value,Unit", `non-year labels stay neutral "Label" — no guessing "County" ("${lines(placeAuto)[0]}")`);

console.log("\n== safeFilename ==");
assert(safeFilename("Median household income", "csv") === "Median-household-income.csv", "spaces → hyphens, extension appended");
assert(safeFilename("  ", "png") === "chart.png", "blank title falls back to chart");
assert(safeFilename("A/B: 2021–2023!", "csv") === "A-B-2021-2023.csv", "punctuation collapses to hyphens, trimmed");

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
