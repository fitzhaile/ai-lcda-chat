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

console.log("\n== dual-axis line (exactly two units) ==");
const dual = renderChart({ chart_type: "line", points: [
  { label: "2021", value: 52000, unit: "$", series: "Median income" }, { label: "2022", value: 54000, unit: "$", series: "Median income" },
  { label: "2021", value: 4.1, unit: "%", series: "Unemployment rate" }, { label: "2022", value: 3.6, unit: "%", series: "Unemployment rate" },
]});
assert(!!dual && dual.includes("Median income (left)") && dual.includes("Unemployment rate (right)"), "legend marks which axis each series reads against");
assert(/text-anchor="start"[^>]*>(?:[^<]*%)/.test(dual) || dual.includes(">4%<") || /%<\/text>/.test(dual), "right axis carries the % ticks");
assert((dual.match(/<path[^>]*stroke="var\(--c/g) || []).length === 2, "two lines, one per metric");

console.log("\n== three units on one line chart → honest table fallback ==");
const triple = renderChart({ chart_type: "line", points: [
  { label: "2021", value: 52000, unit: "$", series: "A" },
  { label: "2021", value: 4.1, unit: "%", series: "B" },
  { label: "2021", value: 61000, unit: "jobs", series: "C" },
]});
assert(triple === null, "renderer refuses a triple-scale plot (null → table)");

console.log("\n== grouped bars with mixed units → table fallback ==");
const mixedBars = renderChart({ chart_type: "bar", points: [
  { label: "Liberty", value: 59013, unit: "$", series: "Income" },
  { label: "Liberty", value: 4.1, unit: "%", series: "Unemployment" },
]});
assert(mixedBars === null, "bars on two scales refused (null → table)");

console.log("\n== scatter (x from x_claim, y from claim) ==");
const sc = renderChart({ chart_type: "scatter", points: [
  { label: "Liberty", value: 59013, unit: "$", x_value: 66826, x_unit: "" },
  { label: "Chatham", value: 69575, unit: "$", x_value: 296329, x_unit: "" },
  { label: "Bryan", value: 94234, unit: "$", x_value: 46884, x_unit: "" },
]});
assert(!!sc && (sc.match(/<circle/g) || []).length === 3, "one dot per place");
assert(sc.includes("Liberty") && sc.includes("Chatham") && sc.includes("Bryan"), "dots are labeled with place names");
const scNoX = renderChart({ chart_type: "scatter", points: [{ label: "Liberty", value: 59013, unit: "$" }] });
assert(scNoX === null, "scatter without x values falls back to a table");

console.log("\n== radar (≥3 axes, per-axis normalization, one polygon per series) ==");
const rd = renderChart({ chart_type: "radar", points: [
  { label: "Income", value: 59013, unit: "$", series: "Liberty" }, { label: "Population", value: 66826, unit: "", series: "Liberty" }, { label: "Employment", value: 19734, unit: "jobs", series: "Liberty" },
  { label: "Income", value: 69575, unit: "$", series: "Chatham" }, { label: "Population", value: 296329, unit: "", series: "Chatham" }, { label: "Employment", value: 180000, unit: "jobs", series: "Chatham" },
]});
assert(!!rd && (rd.match(/<polygon[^>]*fill="var\(--c/g) || []).length === 2, "two series polygons");
assert(rd.includes("Income") && rd.includes("Population") && rd.includes("Employment"), "axis labels present");
const rd2 = renderChart({ chart_type: "radar", points: [
  { label: "A", value: 1 }, { label: "B", value: 2 },
]});
assert(rd2 === null, "radar with <3 axes falls back to a table");

console.log("\n== polar area (rose: equal angles, radius by value) ==");
const pl = renderChart({ chart_type: "polar", points: [
  { label: "Manufacturing", value: 2205, unit: "jobs" }, { label: "Retail", value: 2600, unit: "jobs" }, { label: "Health care", value: 3100, unit: "jobs" },
]});
assert(!!pl && (pl.match(/<path/g) || []).length === 3, "one wedge per category");
assert(pl.includes("Manufacturing") && pl.includes("2,205"), "legend carries labels and values");

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
