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

console.log("\n== multi-series adds a Series column ==");
const multi = chartToCSV([
  { label: "2021", series: "Alpha County", value: 100, unit: "$" },
  { label: "2021", series: "Beta County", value: 200, unit: "$" },
]);
assert(lines(multi)[0] === "Label,Series,Value,Unit", `header includes Series ("${lines(multi)[0]}")`);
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

console.log("\n== safeFilename ==");
assert(safeFilename("Median household income", "csv") === "Median-household-income.csv", "spaces → hyphens, extension appended");
assert(safeFilename("  ", "png") === "chart.png", "blank title falls back to chart");
assert(safeFilename("A/B: 2021–2023!", "csv") === "A-B-2021-2023.csv", "punctuation collapses to hyphens, trimmed");

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
