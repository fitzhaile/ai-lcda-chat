// Offline check of the SVG chart renderer (pure function, no network, no Claude):
// single-series behavior unchanged; `series`-tagged points produce multi-line /
// grouped-bar charts with a legend; data gaps break lines instead of faking
// continuity; scatter/radar/polar render; dual-axis appears for exactly two units
// and dishonest shapes fall back to tables. Also checks the answer schema accepts
// series/x_claim_id-tagged chart points.
//
// DATA RULE (CLAUDE.md "No fabricated data"): every value and place name below is
// DELIBERATELY SYNTHETIC ("Alpha County", round numbers) — these are geometry
// inputs for shape/structure assertions, never real data, so nothing here can be
// mistaken for or copied as a fact.
//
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
  { label: "Y1", value: 4, unit: "%" }, { label: "Y2", value: 3.5, unit: "%" }, { label: "Y3", value: 3, unit: "%" },
]});
assert(!!line1 && line1.includes("<svg"), "single-series line renders");
assert(count(line1, /stroke="var\(--c2\)"/g) >= 1 && !line1.includes("var(--c3)"), "single line uses the single-series color, no extra palette");
const bar1 = renderChart({ chart_type: "bar", points: [
  { label: "Alpha County", value: 100, unit: "$" }, { label: "Beta County", value: 200, unit: "$" },
]});
assert(count(bar1, /<rect/g) === 2 && bar1.includes('fill="var(--c1)"'), "single-series bar: one rect per point, single color");

console.log("\n== multi-series line ==");
const pts2 = [
  { label: "Y1", value: 100, unit: "$", series: "Alpha County" }, { label: "Y2", value: 120, unit: "$", series: "Alpha County" }, { label: "Y3", value: 140, unit: "$", series: "Alpha County" },
  { label: "Y1", value: 200, unit: "$", series: "Beta County" }, { label: "Y2", value: 220, unit: "$", series: "Beta County" }, { label: "Y3", value: 240, unit: "$", series: "Beta County" },
];
const ml = renderChart({ chart_type: "line", points: pts2 });
assert(count(ml, /<path[^>]*stroke="var\(--c1\)"/g) === 1 && count(ml, /<path[^>]*stroke="var\(--c2\)"/g) === 1, "two series → two line paths in palette order");
assert(ml.includes("Alpha County") && ml.includes("Beta County"), "legend shows both series names");
assert(count(ml, /<circle[^>]*r="3\.4"/g) === 6, "a visible marker per point (6)");

console.log("\n== multi-series line with a data gap ==");
const gap = renderChart({ chart_type: "line", points: [
  ...pts2.slice(0, 3),
  { label: "Y1", value: 200, unit: "$", series: "Beta County" }, { label: "Y3", value: 240, unit: "$", series: "Beta County" }, // Y2 missing
]});
const betaPath = (gap.match(/<path d="([^"]+)"[^>]*stroke="var\(--c2\)"/) || [])[1] || "";
assert(count(betaPath, /M/g) === 2, `gap year breaks the line into two segments (path has 2 M commands: "${betaPath}")`);

console.log("\n== grouped bars ==");
const gb = renderChart({ chart_type: "bar", points: [
  { label: "Metric one", value: 100, unit: "$", series: "Alpha County" },
  { label: "Metric one", value: 200, unit: "$", series: "Beta County" },
  { label: "Metric two", value: 50, unit: "$", series: "Alpha County" },
  { label: "Metric two", value: 80, unit: "$", series: "Beta County" },
]});
assert(count(gb, /<rect[^>]*fill="var\(--c1\)"/g) === 3 && count(gb, /<rect[^>]*fill="var\(--c2\)"/g) === 3, "2 groups × 2 series → 2 bars per series (+1 legend swatch each)");
assert(gb.includes("Metric one") && gb.includes("Metric two"), "group labels present");

console.log("\n== grouped bars with a missing series slot ==");
const gb2 = renderChart({ chart_type: "bar", points: [
  { label: "Metric one", value: 100, unit: "$", series: "Alpha County" },
  { label: "Metric one", value: 200, unit: "$", series: "Beta County" },
  { label: "Metric two", value: 50, unit: "$", series: "Alpha County" }, // Beta missing here
]});
assert(count(gb2, /<rect/g) === 3 + 2, "missing series/group combo leaves an empty slot (3 bars + 2 legend swatches)");

console.log("\n== pie ignores series; schema accepts series + x_claim_id ==");
const pie = renderChart({ chart_type: "pie", points: [
  { label: "A", value: 30, series: "x" }, { label: "B", value: 70, series: "y" },
]});
assert(!!pie && pie.includes("<svg"), "pie with series tags still renders (series not applicable)");
const v = validateComposed({
  summary: "Trend comparison below.",
  blocks: [{ type: "chart", chart_type: "scatter", title: "Synthetic", points: [{ label: "Alpha County", claim_id: "c1", series: "s", x_claim_id: "c2" }] }],
  claims: [
    { id: "c1", label: "metric one", value: 100, grounding_id: "g1" },
    { id: "c2", label: "metric two", value: 200, grounding_id: "g2" },
  ],
  data_gaps: [],
});
assert(v.ok, `schema accepts series + x_claim_id chart points (${v.errors.join("; ") || "no errors"})`);

console.log("\n== dual-axis line (exactly two units) ==");
const dual = renderChart({ chart_type: "line", points: [
  { label: "Y1", value: 100, unit: "$", series: "Metric dollars" }, { label: "Y2", value: 120, unit: "$", series: "Metric dollars" },
  { label: "Y1", value: 4, unit: "%", series: "Metric percent" }, { label: "Y2", value: 3.5, unit: "%", series: "Metric percent" },
]});
assert(!!dual && dual.includes("Metric dollars (left)") && dual.includes("Metric percent (right)"), "legend marks which axis each series reads against");
assert(/%<\/text>/.test(dual), "right axis carries the % ticks");
assert((dual.match(/<path[^>]*stroke="var\(--c/g) || []).length === 2, "two lines, one per metric");

console.log("\n== three units on one line chart → honest table fallback ==");
const triple = renderChart({ chart_type: "line", points: [
  { label: "Y1", value: 100, unit: "$", series: "A" },
  { label: "Y1", value: 4, unit: "%", series: "B" },
  { label: "Y1", value: 60, unit: "jobs", series: "C" },
]});
assert(triple === null, "renderer refuses a triple-scale plot (null → table)");

console.log("\n== grouped bars with mixed units → table fallback ==");
const mixedBars = renderChart({ chart_type: "bar", points: [
  { label: "Alpha County", value: 100, unit: "$", series: "Dollars" },
  { label: "Alpha County", value: 4, unit: "%", series: "Percent" },
]});
assert(mixedBars === null, "bars on two scales refused (null → table)");

console.log("\n== scatter (x from x_claim, y from claim) ==");
const sc = renderChart({ chart_type: "scatter", points: [
  { label: "Alpha County", value: 100, unit: "$", x_value: 1000, x_unit: "" },
  { label: "Beta County", value: 200, unit: "$", x_value: 5000, x_unit: "" },
  { label: "Gamma County", value: 300, unit: "$", x_value: 2000, x_unit: "" },
]});
assert(!!sc && count(sc, /<circle[^>]*r="5"/g) === 3, "one visible dot per place");
assert(sc.includes("Alpha County") && sc.includes("Beta County") && sc.includes("Gamma County"), "dots are labeled with place names");
const scNoX = renderChart({ chart_type: "scatter", points: [{ label: "Alpha County", value: 100, unit: "$" }] });
assert(scNoX === null, "scatter without x values falls back to a table");

console.log("\n== radar (≥3 axes, per-axis normalization, one polygon per series) ==");
const rd = renderChart({ chart_type: "radar", points: [
  { label: "Axis one", value: 100, unit: "$", series: "Series A" }, { label: "Axis two", value: 1000, unit: "", series: "Series A" }, { label: "Axis three", value: 60, unit: "jobs", series: "Series A" },
  { label: "Axis one", value: 200, unit: "$", series: "Series B" }, { label: "Axis two", value: 5000, unit: "", series: "Series B" }, { label: "Axis three", value: 90, unit: "jobs", series: "Series B" },
]});
assert(!!rd && (rd.match(/<polygon[^>]*fill="var\(--c/g) || []).length === 2, "two series polygons");
assert(rd.includes("Axis one") && rd.includes("Axis two") && rd.includes("Axis three"), "axis labels present");
const rd2 = renderChart({ chart_type: "radar", points: [
  { label: "A", value: 1 }, { label: "B", value: 2 },
]});
assert(rd2 === null, "radar with <3 axes falls back to a table");

console.log("\n== polar area (rose: equal angles, radius by value) ==");
const pl = renderChart({ chart_type: "polar", points: [
  { label: "Category one", value: 1200, unit: "jobs" }, { label: "Category two", value: 2600, unit: "jobs" }, { label: "Category three", value: 3100, unit: "jobs" },
]});
assert(!!pl && (pl.match(/<path/g) || []).length === 3, "one wedge per category");
assert(pl.includes("Category one") && pl.includes("1,200"), "legend carries labels and values");

console.log("\n== style overrides (cosmetic; data unchanged) ==");
const CUSTOM = ["#e11d48", "#16a34a", "#1d4ed8"];
const mlBase = { chart_type: "line", points: [
  { label: "Y1", value: 100, unit: "$", series: "Alpha County" }, { label: "Y2", value: 120, unit: "$", series: "Alpha County" },
  { label: "Y1", value: 200, unit: "$", series: "Beta County" }, { label: "Y2", value: 220, unit: "$", series: "Beta County" },
]};
const mlOver = renderChart(mlBase, { palette: CUSTOM });
assert(mlOver.includes("#e11d48") && mlOver.includes("#16a34a"), "custom palette colors the multi-series lines");
assert(!/stroke="var\(--c1\)"/.test(mlOver), "default palette var() not used for series strokes when overridden");

const axisOver = renderChart({ chart_type: "line", points: [{ label: "2021", value: 4, unit: "%" }, { label: "2022", value: 3, unit: "%" }] }, { axisFontSize: 16 });
assert(axisOver.includes('font-size="16"'), "axisFontSize override applied to tick labels");
assert(!/font-size="10.5"/.test(axisOver), "default 10.5 tick size fully replaced when overridden");

const pieOver = renderChart({ chart_type: "pie", points: [{ label: "A", value: 30 }, { label: "B", value: 70 }] }, { palette: CUSTOM });
assert(pieOver.includes("#e11d48") && pieOver.includes("#16a34a"), "custom palette colors pie slices");

const barSpec = { chart_type: "bar", points: [{ label: "A", value: 1, unit: "$" }, { label: "B", value: 2, unit: "$" }] };
const a1 = renderChart(barSpec), a2 = renderChart(barSpec, {}), a3 = renderChart(barSpec, { palette: [], axisFontSize: 0 });
assert(a1 === a2 && a2 === a3, "no / empty {} / invalid overrides render byte-identically to defaults");

// Single-series recolor: a single bar reads palette[0], a single line reads palette[1].
// The Format control sends palette = [color, color] for single-series, so both honor it.
const barRecolor = renderChart(barSpec, { palette: ["#abc123", "#abc123"] });
assert(barRecolor.includes('fill="#abc123"') && !/fill="var\(--c1\)"/.test(barRecolor), "single-series bar honors a palette override (no default --c1)");
const lineRecolor = renderChart({ chart_type: "line", points: [{ label: "Y1", value: 4, unit: "%" }, { label: "Y2", value: 3, unit: "%" }] }, { palette: ["#abc123", "#def456"] });
assert(lineRecolor.includes('stroke="#def456"') && !/stroke="var\(--c2\)"/.test(lineRecolor), "single-series line honors a palette override (no default --c2)");

console.log("\n== per-axis font size (X and Y independent) ==");
const lineAxis = { chart_type: "line", points: [{ label: "2021", value: 4, unit: "%" }, { label: "2022", value: 3, unit: "%" }] };
const yOnly = renderChart(lineAxis, { yAxisFontSize: 20 });
assert(yOnly.includes('font-size="20"') && yOnly.includes('font-size="10.5"'), "yAxisFontSize resizes left ticks only; x labels stay default 10.5");
const xOnly = renderChart(lineAxis, { xAxisFontSize: 20 });
assert(xOnly.includes('font-size="20"') && xOnly.includes('font-size="10.5"'), "xAxisFontSize resizes bottom labels only; y ticks stay default 10.5");
const bothAx = renderChart(lineAxis, { axisFontSize: 20 });
assert(bothAx.includes('font-size="20"') && !bothAx.includes('font-size="10.5"'), "axisFontSize (back-compat alias) resizes BOTH axes");

console.log("\n== multi-color bars (single-series) ==");
const mcBar = renderChart({ chart_type: "bar", points: [
  { label: "A", value: 100, unit: "$" }, { label: "B", value: 200, unit: "$" }, { label: "C", value: 150, unit: "$" },
] }, { multiColorBars: true });
assert(mcBar.includes('fill="var(--c1)"') && mcBar.includes('fill="var(--c2)"') && mcBar.includes('fill="var(--c3)"'), "multiColorBars cycles the palette across single-series bars");
const mcCustom = renderChart({ chart_type: "bar", points: [{ label: "A", value: 1, unit: "$" }, { label: "B", value: 2, unit: "$" }] }, { multiColorBars: true, palette: ["#111111", "#222222"] });
assert(mcCustom.includes('fill="#111111"') && mcCustom.includes('fill="#222222"'), "multiColorBars honors a custom palette");

console.log("\n== bar thickness ==");
const barBase = { chart_type: "bar", points: [{ label: "A", value: 1, unit: "$" }, { label: "B", value: 2, unit: "$" }] };
assert(renderChart(barBase, { barThickness: 1 }) === renderChart(barBase), "barThickness:1 is byte-identical to the default");
const thick = renderChart(barBase, { barThickness: 2 });
assert(thick.includes('height="36"') && !renderChart(barBase).includes('height="36"'), "barThickness:2 doubles bar height (18→36)");

console.log("\n== legend font size ==");
const lgBig = renderChart({ chart_type: "line", points: pts2 }, { legendFontSize: 18 });
assert(lgBig.includes('font-size="18"') && !/font-size="11\.5"/.test(lgBig), "legendFontSize resizes the legend series text (default 11.5 replaced)");
const pieLgBig = renderChart({ chart_type: "pie", points: [{ label: "A", value: 30 }, { label: "B", value: 70 }] }, { legendFontSize: 18 });
assert(pieLgBig.includes('font-size="18"'), "legendFontSize resizes pie slice labels");
assert(renderChart({ chart_type: "line", points: pts2 }) === renderChart({ chart_type: "line", points: pts2 }, { legendFontSize: 0 }), "legendFontSize:0 (invalid) → byte-identical default");

console.log("\n== hover tooltips (data-tip on every data point) ==");
const tipBar = renderChart({ chart_type: "bar", points: [{ label: "Alpha County", value: 100, unit: "$" }, { label: "Beta County", value: 200, unit: "$" }] });
assert(count(tipBar, /data-tip=/g) === 2 && tipBar.includes("Alpha County — $100"), "each bar carries a data-tip with label + exact value");
const tipLine = renderChart({ chart_type: "line", points: [{ label: "2021", value: 4, unit: "%" }, { label: "2022", value: 3, unit: "%" }] });
assert(count(tipLine, /class="pt"/g) === 2 && count(tipLine, /data-tip=/g) === 2 && tipLine.includes("2021 — 4%"), "single line: one hover hit-target per point with its value");
assert(count(ml, /data-tip=/g) === 6 && ml.includes("Alpha County · Y1 — $100"), "multi-line tips read series · category — value");
const tipGrouped = renderChart({ chart_type: "bar", points: [
  { label: "Metric one", value: 100, unit: "$", series: "Alpha" }, { label: "Metric one", value: 200, unit: "$", series: "Beta" },
] });
assert(tipGrouped.includes("Alpha · Metric one — $100"), "grouped-bar tips read series · group — value");
const tipPie = renderChart({ chart_type: "pie", points: [{ label: "A", value: 30 }, { label: "B", value: 70 }] });
assert(count(tipPie, /data-tip=/g) === 2 && tipPie.includes("B — 70 (70%)"), "pie slices carry value + percent tips");
assert(count(sc, /data-tip=/g) === 3 && sc.includes("Alpha County — $100 (x 1,000)"), "scatter tips include both x and y");
const tipPolar = renderChart({ chart_type: "polar", points: [{ label: "Cat one", value: 1200, unit: "jobs" }, { label: "Cat two", value: 2600, unit: "jobs" }, { label: "Cat three", value: 3100, unit: "jobs" }] });
assert(count(tipPolar, /data-tip=/g) === 3 && tipPolar.includes("Cat one — 1,200 jobs"), "polar wedges carry value tips");

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
