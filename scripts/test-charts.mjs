// Offline check of the SVG chart renderer (pure function, no network, no Claude):
// single-series behavior unchanged; `series`-tagged points produce multi-line /
// grouped-bar charts with a legend; data gaps break lines instead of faking
// continuity. Also checks the answer schema accepts series-tagged chart points.
// Run: node scripts/test-charts.mjs

import { renderChart } from "../lib/render/svg.mjs";
import { validateComposed } from "../lib/answer/schema.mjs";

let pass = 0, fail = 0;
const assert = (ok, what) => {
  ok ? pass++ : fail++;
  console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`);
  return ok;
};
const count = (s, re) => (s.match(re) || []).length;

console.log("== single-series (unchanged behavior) ==");
const line1 = renderChart({ chart_type: "line", points: [
  { label: "2021", value: 4.1, unit: "%" }, { label: "2022", value: 3.6, unit: "%" }, { label: "2023", value: 3.4, unit: "%" },
]});
assert(!!line1 && line1.includes("<svg"), "single-series line renders");
assert(count(line1, /stroke="var\(--c2\)"/g) >= 1 && !line1.includes("var(--c3)"), "single line uses the single-series color, no extra palette");
const bar1 = renderChart({ chart_type: "bar", points: [
  { label: "Liberty", value: 59013, unit: "$" }, { label: "Chatham", value: 70000, unit: "$" },
]});
assert(count(bar1, /<rect/g) === 2 && bar1.includes('fill="var(--c1)"'), "single-series bar: one rect per point, single color");

console.log("\n== multi-series line ==");
const pts2 = [
  { label: "2021", value: 50000, unit: "$", series: "Liberty" }, { label: "2022", value: 52000, unit: "$", series: "Liberty" }, { label: "2023", value: 54000, unit: "$", series: "Liberty" },
  { label: "2021", value: 65000, unit: "$", series: "Chatham" }, { label: "2022", value: 67000, unit: "$", series: "Chatham" }, { label: "2023", value: 70000, unit: "$", series: "Chatham" },
];
const ml = renderChart({ chart_type: "line", points: pts2 });
assert(count(ml, /<path[^>]*stroke="var\(--c1\)"/g) === 1 && count(ml, /<path[^>]*stroke="var\(--c2\)"/g) === 1, "two series → two line paths in palette order");
assert(ml.includes("Liberty") && ml.includes("Chatham"), "legend shows both series names");
assert(count(ml, /<circle/g) === 6, "a marker per point (6)");

console.log("\n== multi-series line with a data gap ==");
const gap = renderChart({ chart_type: "line", points: [
  ...pts2.slice(0, 3),
  { label: "2021", value: 65000, unit: "$", series: "Chatham" }, { label: "2023", value: 70000, unit: "$", series: "Chatham" }, // 2022 missing
]});
const chathamPath = (gap.match(/<path d="([^"]+)"[^>]*stroke="var\(--c2\)"/) || [])[1] || "";
assert(count(chathamPath, /M/g) === 2, `gap year breaks the line into two segments (path has 2 M commands: "${chathamPath}")`);

console.log("\n== grouped bars ==");
const gb = renderChart({ chart_type: "bar", points: [
  { label: "Median income", value: 59013, unit: "$", series: "Liberty" },
  { label: "Median income", value: 70000, unit: "$", series: "Chatham" },
  { label: "Median rent", value: 1200, unit: "$", series: "Liberty" },
  { label: "Median rent", value: 1500, unit: "$", series: "Chatham" },
]});
assert(count(gb, /<rect[^>]*fill="var\(--c1\)"/g) === 3 && count(gb, /<rect[^>]*fill="var\(--c2\)"/g) === 3, "2 groups × 2 series → 2 bars per series (+1 legend swatch each)");
assert(gb.includes("Median income") && gb.includes("Median rent"), "group labels present");

console.log("\n== grouped bars with a missing series slot ==");
const gb2 = renderChart({ chart_type: "bar", points: [
  { label: "Median income", value: 59013, unit: "$", series: "Liberty" },
  { label: "Median income", value: 70000, unit: "$", series: "Chatham" },
  { label: "Median rent", value: 1200, unit: "$", series: "Liberty" }, // Chatham rent missing
]});
assert(count(gb2, /<rect/g) === 3 + 2, "missing series/group combo leaves an empty slot (3 bars + 2 legend swatches)");

console.log("\n== pie ignores series; schema accepts series ==");
const pie = renderChart({ chart_type: "pie", points: [
  { label: "A", value: 30, series: "x" }, { label: "B", value: 70, series: "y" },
]});
assert(!!pie && pie.includes("<svg"), "pie with series tags still renders (series not applicable)");
const v = validateComposed({
  summary: "Trend comparison below.",
  blocks: [{ type: "chart", chart_type: "line", title: "Income trend", points: [{ label: "2023", claim_id: "c1", series: "Liberty" }] }],
  claims: [{ id: "c1", label: "income", value: 59013, grounding_id: "g1" }],
  data_gaps: [],
});
assert(v.ok, `schema accepts series-tagged chart points (${v.errors.join("; ") || "no errors"})`);

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
