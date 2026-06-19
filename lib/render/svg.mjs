// Bespoke SVG chart renderer. Returns just the <svg> plot as a string; the
// "exhibit" plate (title + cited source note) is HTML around it (see AnswerView).
//
// Charts are themed with the page's CSS variables (--c1.., --grid, fonts) so the
// inline SVG matches the design system and stays consistent. The renderer is
// deterministic and value-driven — labels are always the supplied numbers.

import { formatValue, withCommas, compactNumber, ticks, niceMax } from "./format.mjs";

// Clean value label for a bar: keep $ / % explicit, but drop noun-unit words
// (employees, acres…) since the exhibit title already supplies that context.
function barLabel(value, unit) {
  if (unit === "$") return formatValue(value, "$", { compact: true });
  if (unit === "%") return formatValue(value, "%");
  return withCommas(value);
}

const W = 720;

function esc(s) {
  return String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);
}

// Palette colors are interpolated raw into fill="…"/stroke="…" SVG attributes. A
// user-supplied chart "style" (persisted via the chart-style API, then re-rendered
// on the public share page) could otherwise smuggle an attribute-breakout payload
// such as `#000"/><image onerror=…>`. Accept only recognizable color tokens — hex,
// CSS var(), rgb()/hsl(), or a bare color name — and fall back to a safe default for
// anything else, so a crafted palette can never inject markup.
const COLOR_OK = /^(#[0-9a-fA-F]{3,8}|var\(--[a-zA-Z0-9_-]+\)|rgba?\([\d.,%\s]+\)|hsla?\([\d.,%\s]+\)|[a-zA-Z]{1,20})$/;
function safeColor(c, fallback) {
  return typeof c === "string" && COLOR_OK.test(c.trim()) ? c.trim() : fallback;
}

function truncate(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function txt(x, y, str, { size = 12, fill = "var(--ink)", anchor = "start", mono = false, weight = 400 } = {}) {
  const fam = mono ? "var(--font-mono)" : "var(--font-body)";
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}" style="font-family:${fam},sans-serif">${esc(str)}</text>`;
}

function wrap(h, inner) {
  return `<svg viewBox="0 0 ${W} ${h}" class="exhibit__svg" role="img" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
}

// Hover tooltips: a `data-tip` attribute on a data-point shape carries the text
// that ChartExhibit shows (styled) when the pointer is over it. `hitDot` is an
// invisible, enlarged hover target placed over small circle markers so points on
// line/scatter/radar charts are easy to hover; bars and pie/polar wedges are
// large enough to carry `data-tip` on the shape itself.
function tipAttr(text) {
  return ` data-tip="${esc(String(text))}"`;
}
function hitDot(cx, cy, text, r = 9) {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="transparent" pointer-events="all" class="pt"${tipAttr(text)}/>`;
}

const compact = (v, unit) => formatValue(v, unit, { compact: true });
const PALETTE = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"];

// Effective theme for one render: user overrides (from a Format control) fall back
// to the design-system defaults, so renderChart(spec) with no overrides is
// byte-identical to before. palette = series/bar/line/slice colors. xAxisSize /
// yAxisSize are axis tick-label point sizes; null means "use this chart's own
// default" (so each call site keeps its original literal — 10.5 for value ticks,
// 12.5 for bar category labels). multiColorBars cycles the palette across a
// single-series bar chart; barThickness scales bar height (1 = unchanged).
const DEFAULT_THEME = { palette: PALETTE, xAxisSize: null, yAxisSize: null, multiColorBars: false, barThickness: 1 };

// Horizontal legend for multi-series charts; wraps onto more rows when needed.
// Returns the svg fragment plus the vertical space it consumed.
function legend(names, x0, theme = DEFAULT_THEME) {
  const lsz = theme.legendSize ?? 11.5;
  let x = x0, y = 14;
  let s = "";
  names.forEach((name, i) => {
    const wEst = 22 + Math.min(String(name).length, 30) * 6.6 * (lsz / 11.5) + 14; // scale spacing with the legend font
    if (x + wEst > W - 20 && x > x0) { x = x0; y += 18; }
    s += `<rect x="${x}" y="${y - 9}" width="11" height="11" rx="2.5" fill="${theme.palette[i % theme.palette.length]}"/>`;
    // 30 chars keeps dual-axis tags ("… (right)") intact — never truncate the axis marker away
    s += txt(x + 16, y + 1, truncate(name, 30), { size: theme.legendSize ?? 11.5, fill: "var(--ink-2)" });
    x += wEst;
  });
  return { svg: s, height: y + 12 };
}

// ---- Horizontal bar (ranked) ------------------------------------------------
function barChart(points, theme = DEFAULT_THEME) {
  // Keep each bar's ORIGINAL data index (_i) through the value sort, so a per-bar
  // color picker (which the user sees in data order) maps to the right bar even
  // though bars are drawn ranked.
  const data = points.map((p, i) => ({ ...p, _i: i })).sort((a, b) => b.value - a.value);
  const bh = Math.max(2, Math.round(18 * theme.barThickness)); // 18 = default bar height (thickness 1)
  const rowH = bh + 12; // 12 = inter-bar gap; keeps spacing proportional as bars thicken
  const padT = 14;
  const padB = 30;
  const labelW = 210;
  const valueW = 70;
  const plotX = labelW + 12;
  const plotW = W - plotX - valueW;
  const h = padT + data.length * rowH + padB;
  const unit = data[0]?.unit;
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const xv = (v) => plotX + (max ? (v / max) * plotW : 0);
  const bottom = padT + data.length * rowH;

  let s = "";
  for (const t of ticks(max, 4)) {
    const gx = xv(t);
    s += `<line x1="${gx}" y1="${padT}" x2="${gx}" y2="${bottom}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(gx, bottom + 16, compact(t, unit), { size: theme.xAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  }
  data.forEach((d, i) => {
    const y = padT + i * rowH + 4;
    const bw = Math.max(2, xv(d.value) - plotX);
    const fill = theme.multiColorBars ? theme.palette[d._i % theme.palette.length] : theme.palette[0];
    s += `<rect x="${plotX}" y="${y}" width="${bw}" height="${bh}" rx="2.5" fill="${fill}"${tipAttr(`${d.label} — ${formatValue(d.value, d.unit)}`)}/>`;
    s += txt(labelW, y + bh / 2 + 4, truncate(d.label, 32), { size: theme.yAxisSize ?? 12.5, fill: "var(--ink-2)", anchor: "end" });
    s += txt(plotX + bw + 8, y + bh / 2 + 4, barLabel(d.value, d.unit), {
      size: 11.5, fill: "var(--ink)", anchor: "start", mono: true, weight: 600,
    });
  });
  s += `<line x1="${plotX}" y1="${padT}" x2="${plotX}" y2="${bottom}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Line (time series) -----------------------------------------------------
function lineChart(points, theme = DEFAULT_THEME) {
  const data = points;
  const h = 300;
  const padL = 66; // wide enough for "100K USD"-style ticks without clipping the first character
  const padR = 22;
  const padT = 18;
  const padB = 42;
  const plotW = W - padL - padR;
  const plotH = h - padT - padB;
  const unit = data[0]?.unit;
  const max = niceMax(Math.max(...data.map((d) => d.value), 0));
  const X = (i) => padL + (data.length <= 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const Y = (v) => padT + plotH - (max ? (v / max) * plotH : 0);

  let s = "";
  for (const t of ticks(max, 4)) {
    const gy = Y(t);
    s += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(padL - 9, gy + 3.5, compact(t, unit), { size: theme.yAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "end", mono: true });
  }
  const area = `M${X(0)},${padT + plotH} ` + data.map((p, i) => `L${X(i)},${Y(p.value)}`).join(" ") + ` L${X(data.length - 1)},${padT + plotH} Z`;
  s += `<path d="${area}" fill="${theme.palette[1]}" opacity="0.08"/>`;
  const path = data.map((p, i) => `${i ? "L" : "M"}${X(i)},${Y(p.value)}`).join(" ");
  s += `<path d="${path}" fill="none" stroke="${theme.palette[1]}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  data.forEach((p, i) => {
    s += `<circle cx="${X(i)}" cy="${Y(p.value)}" r="3.6" fill="var(--panel)" stroke="${theme.palette[1]}" stroke-width="2"/>`;
    s += hitDot(X(i), Y(p.value), `${p.label} — ${formatValue(p.value, p.unit)}`);
    s += txt(X(i), h - padB + 20, truncate(p.label, 12), { size: theme.xAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  });
  s += `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Multi-series line (one line per series, e.g. one per county/ZCTA) -------
// Series with EXACTLY two distinct units (e.g. $ and %) get a dual-axis chart:
// left axis scales the first unit, right axis the second, and each legend entry
// says which axis its line reads against. Three or more units can't be drawn
// honestly on one plot — the renderer returns null and the caller falls back to
// a table.
function multiLineChart(points, names, theme = DEFAULT_THEME) {
  const cats = [];
  for (const p of points) if (!cats.includes(p.label)) cats.push(p.label);
  const unitOf = {};
  for (const n of names) unitOf[n] = points.find((p) => p.series === n && p.unit != null)?.unit ?? "";
  const realUnits = [...new Set(names.map((n) => unitOf[n]).filter(Boolean))];
  if (realUnits.length > 2) return null; // honest fallback: a table beats a misleading triple-scale plot
  // Dual-axis ONLY with exactly two REAL units AND every series carrying one — a unit-less
  // series can't be assigned to a left/right axis, so an empty unit keeps the chart
  // single-axis (treated as "unknown") instead of spawning a bare-number right axis.
  const dual = realUnits.length === 2 && names.every((n) => unitOf[n]);
  const units = dual ? realUnits : [realUnits[0] ?? ""];

  const padL = 66, padR = dual ? 62 : 22, padB = 42; // room for "100K USD"-style ticks on either axis
  const displayNames = dual ? names.map((n) => `${n} (${unitOf[n] === units[0] ? "left" : "right"})`) : names;
  const lg = legend(displayNames, padL, theme);
  const padTop = 10 + lg.height;
  const h = 300 + lg.height;
  const plotW = W - padL - padR;
  const plotH = h - padTop - padB;

  const maxFor = (unit) => niceMax(Math.max(...points.filter((p) => (unitOf[p.series] ?? "") === unit).map((d) => d.value), 0));
  const maxL = dual ? maxFor(units[0]) : niceMax(Math.max(...points.map((d) => d.value), 0)); // single-axis: scale to ALL series
  const maxR = dual ? maxFor(units[1]) : 0;
  const X = (i) => padL + (cats.length <= 1 ? plotW / 2 : (i / (cats.length - 1)) * plotW);
  const YL = (v) => padTop + plotH - (maxL ? (v / maxL) * plotH : 0);
  const YR = (v) => padTop + plotH - (maxR ? (v / maxR) * plotH : 0);
  const Yof = (series) => (dual && unitOf[series] === units[1] ? YR : YL);

  let s = lg.svg;
  for (const t of ticks(maxL, 4)) {
    const gy = YL(t);
    s += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(padL - 9, gy + 3.5, compact(t, units[0]), { size: theme.yAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "end", mono: true });
  }
  if (dual) {
    for (const t of ticks(maxR, 4)) {
      s += txt(W - padR + 9, YR(t) + 3.5, compact(t, units[1]), { size: theme.yAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "start", mono: true });
    }
  }
  names.forEach((name, si) => {
    const color = theme.palette[si % theme.palette.length];
    const Y = Yof(name);
    const byCat = new Map(points.filter((p) => p.series === name).map((p) => [p.label, p.value]));
    // Pen-up on missing categories: a data gap breaks the line instead of faking continuity.
    let d = "", pen = false;
    cats.forEach((c, i) => {
      const v = byCat.get(c);
      if (typeof v !== "number") { pen = false; return; }
      d += `${pen ? "L" : "M"}${X(i)},${Y(v)} `;
      pen = true;
    });
    s += `<path d="${d.trim()}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    const unit = points.find((p) => p.series === name && p.unit != null)?.unit;
    cats.forEach((c, i) => {
      const v = byCat.get(c);
      if (typeof v !== "number") return;
      s += `<circle cx="${X(i)}" cy="${Y(v)}" r="3.4" fill="var(--panel)" stroke="${color}" stroke-width="2"/>`;
      s += hitDot(X(i), Y(v), `${name} · ${c} — ${formatValue(v, unit)}`);
    });
  });
  cats.forEach((c, i) => {
    s += txt(X(i), h - padB + 20, truncate(c, 12), { size: theme.xAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  });
  s += `<line x1="${padL}" y1="${padTop + plotH}" x2="${W - padR}" y2="${padTop + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  if (dual) s += `<line x1="${W - padR}" y1="${padTop}" x2="${W - padR}" y2="${padTop + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Grouped horizontal bars (one color per series within each label group) --
function groupedBarChart(points, names, theme = DEFAULT_THEME) {
  if (new Set(points.map((p) => p.unit ?? "")).size > 1) return null; // bars on two scales mislead — table fallback (mixed units belong on a dual-axis LINE chart)
  const groups = [];
  for (const p of points) if (!groups.includes(p.label)) groups.push(p.label);
  const barH = Math.max(2, Math.round(15 * theme.barThickness)), innerGap = 3, groupPad = 12; // 15 = default per-bar height
  const groupH = names.length * (barH + innerGap) - innerGap + groupPad;
  const labelW = 210, valueW = 70;
  const plotX = labelW + 12;
  const plotW = W - plotX - valueW;
  const lg = legend(names, plotX, theme);
  const padT = 8 + lg.height;
  const padB = 30;
  const h = padT + groups.length * groupH + padB;
  const unit = points.find((p) => p.unit != null)?.unit;
  const max = niceMax(Math.max(...points.map((d) => d.value), 0));
  const xv = (v) => plotX + (max ? (v / max) * plotW : 0);
  const bottom = padT + groups.length * groupH - groupPad / 2;

  let s = lg.svg;
  for (const t of ticks(max, 4)) {
    const gx = xv(t);
    s += `<line x1="${gx}" y1="${padT}" x2="${gx}" y2="${bottom}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(gx, bottom + 16, compact(t, unit), { size: theme.xAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  }
  const byKey = new Map(points.map((p) => [`${p.label}\u0000${p.series}`, p]));
  groups.forEach((g, gi) => {
    const gy = padT + gi * groupH;
    s += txt(labelW, gy + (groupH - groupPad) / 2 + 4, truncate(g, 32), { size: theme.yAxisSize ?? 12.5, fill: "var(--ink-2)", anchor: "end" });
    names.forEach((name, si) => {
      const p = byKey.get(`${g}\u0000${name}`);
      if (!p) return; // a series missing from this group leaves its slot empty (visible gap, not a guess)
      const y = gy + si * (barH + innerGap);
      const bw = Math.max(2, xv(p.value) - plotX);
      s += `<rect x="${plotX}" y="${y}" width="${bw}" height="${barH}" rx="2" fill="${theme.palette[si % theme.palette.length]}"${tipAttr(`${name} · ${g} — ${formatValue(p.value, p.unit ?? unit)}`)}/>`;
      s += txt(plotX + bw + 7, y + barH / 2 + 3.5, barLabel(p.value, p.unit ?? unit), { size: 10.5, fill: "var(--ink)", anchor: "start", mono: true, weight: 600 });
    });
  });
  s += `<line x1="${plotX}" y1="${padT}" x2="${plotX}" y2="${bottom}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Pie / doughnut ---------------------------------------------------------
function slicePath(cx, cy, r, ir, a1, a2, fill, tip) {
  const large = a2 - a1 > Math.PI ? 1 : 0;
  const t = tip ? tipAttr(tip) : "";
  const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
  const x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
  if (ir > 0) {
    const xi1 = cx + ir * Math.cos(a1), yi1 = cy + ir * Math.sin(a1);
    const xi2 = cx + ir * Math.cos(a2), yi2 = cy + ir * Math.sin(a2);
    return `<path d="M${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} L${xi2},${yi2} A${ir},${ir} 0 ${large} 0 ${xi1},${yi1} Z" fill="${fill}" stroke="var(--panel)" stroke-width="1.5"${t}/>`;
  }
  return `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z" fill="${fill}" stroke="var(--panel)" stroke-width="1.5"${t}/>`;
}

function pieChart(points, doughnut, theme = DEFAULT_THEME) {
  const data = points.filter((p) => p.value > 0);
  if (!data.length) return null; // all-zero/empty → table fallback (no empty pie, no fabricated "1" center total)
  const total = data.reduce((a, b) => a + b.value, 0);
  const rows = Math.max(data.length, 4);
  const h = Math.max(260, 40 + rows * 24);
  const cx = 165, cy = h / 2, r = 108, ir = doughnut ? 60 : 0;
  let a = -Math.PI / 2;
  let s = "";
  if (data.length === 1) {
    // A single 100% slice: a full-circle ARC path has coincident endpoints and renders
    // empty, so draw an actual circle (punching the doughnut hole if needed).
    const d = data[0];
    s += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${theme.palette[0]}" stroke="var(--panel)" stroke-width="1.5"${tipAttr(`${d.label} — ${formatValue(d.value, d.unit)} (100%)`)}/>`;
    if (ir > 0) s += `<circle cx="${cx}" cy="${cy}" r="${ir}" fill="var(--panel)"/>`;
  } else {
    data.forEach((d, i) => {
      const a2 = a + (d.value / total) * 2 * Math.PI;
      const pct = Math.round((d.value / total) * 100);
      s += slicePath(cx, cy, r, ir, a, a2, theme.palette[i % theme.palette.length], `${d.label} — ${formatValue(d.value, d.unit)} (${pct}%)`);
      a = a2;
    });
  }
  if (doughnut) {
    s += txt(cx, cy - 2, compactNumber(total), { size: 22, anchor: "middle", weight: 600, mono: true });
    s += txt(cx, cy + 16, "total", { size: 10.5, anchor: "middle", mono: true, fill: "var(--ink-3)" });
  }
  let ly = cy - data.length * 11 + 6;
  data.forEach((d, i) => {
    const pct = Math.round((d.value / total) * 100);
    s += `<rect x="338" y="${ly - 10}" width="11" height="11" rx="2.5" fill="${theme.palette[i % theme.palette.length]}"/>`;
    s += txt(356, ly, truncate(d.label, 32), { size: theme.legendSize ?? 12.5, fill: "var(--ink-2)" });
    s += txt(702, ly, pct + "%", { size: 12, anchor: "end", mono: true, weight: 600 });
    ly += 23;
  });
  return wrap(h, s);
}

// ---- Scatter (two metrics per point: x from x_claim, y from claim) -----------
function scatterChart(points, names, theme = DEFAULT_THEME) {
  const data = points.filter((p) => typeof p.x_value === "number" && !Number.isNaN(p.x_value));
  if (!data.length) return null; // no x values → table fallback
  const padL = 66, padR = 44, padB = 46; // padR fits the right-most centered x tick (e.g. "500K people")
  const lg = names.length >= 2 ? legend(names, padL, theme) : { svg: "", height: 0 };
  const padTop = 16 + lg.height;
  const h = 320 + lg.height;
  const plotW = W - padL - padR;
  const plotH = h - padTop - padB;
  const yUnit = data.find((p) => p.unit != null)?.unit;
  const xUnit = data.find((p) => p.x_unit != null)?.x_unit;
  const yMax = niceMax(Math.max(...data.map((d) => d.value), 0));
  const xMax = niceMax(Math.max(...data.map((d) => d.x_value), 0));
  const X = (v) => padL + (xMax ? (v / xMax) * plotW : 0);
  const Y = (v) => padTop + plotH - (yMax ? (v / yMax) * plotH : 0);

  let s = lg.svg;
  for (const t of ticks(yMax, 4)) {
    s += `<line x1="${padL}" y1="${Y(t)}" x2="${W - padR}" y2="${Y(t)}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(padL - 9, Y(t) + 3.5, compact(t, yUnit), { size: theme.yAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "end", mono: true });
  }
  for (const t of ticks(xMax, 4)) {
    s += `<line x1="${X(t)}" y1="${padTop}" x2="${X(t)}" y2="${padTop + plotH}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(X(t), padTop + plotH + 16, compact(t, xUnit), { size: theme.xAxisSize ?? 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  }
  data.forEach((p) => {
    const color = names.length >= 2 ? theme.palette[Math.max(0, names.indexOf(p.series)) % theme.palette.length] : "var(--c2)";
    s += `<circle cx="${X(p.x_value)}" cy="${Y(p.value)}" r="5" fill="${color}" opacity="0.85" stroke="var(--panel)" stroke-width="1.25"/>`;
    const tipLabel = p.series ? `${p.series} · ${p.label}` : p.label;
    s += hitDot(X(p.x_value), Y(p.value), `${tipLabel} — ${formatValue(p.value, p.unit)} (x ${formatValue(p.x_value, p.x_unit)})`, 10);
    s += txt(X(p.x_value) + 8, Y(p.value) + 4, truncate(p.label, 18), { size: 10.5, fill: "var(--ink-2)" });
  });
  s += `<line x1="${padL}" y1="${padTop}" x2="${padL}" y2="${padTop + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  s += `<line x1="${padL}" y1="${padTop + plotH}" x2="${W - padR}" y2="${padTop + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Radar (≥3 axes; values normalized per axis so mixed units stay honest) ---
function radarChart(points, names, theme = DEFAULT_THEME) {
  const axes = [];
  for (const p of points) if (!axes.includes(p.label)) axes.push(p.label);
  if (axes.length < 3) return null; // a radar with <3 spokes isn't a radar — table fallback
  const seriesNames = names.length >= 2 ? names : [null]; // null = single implicit series
  const lg = names.length >= 2 ? legend(names, 20, theme) : { svg: "", height: 0 };
  const h = 360 + lg.height;
  const cx = W / 2;
  const cy = lg.height + (h - lg.height) / 2 + 4;
  const R = (h - lg.height) / 2 - 44;
  const angle = (i) => -Math.PI / 2 + (i / axes.length) * 2 * Math.PI;
  const axisMax = {};
  for (const ax of axes) axisMax[ax] = niceMax(Math.max(...points.filter((p) => p.label === ax).map((p) => p.value), 0)) || 1;

  let s = lg.svg;
  for (const f of [1 / 3, 2 / 3, 1]) {
    const ring = axes.map((_, i) => `${cx + f * R * Math.cos(angle(i))},${cy + f * R * Math.sin(angle(i))}`).join(" ");
    s += `<polygon points="${ring}" fill="none" stroke="var(--grid)" stroke-width="1"/>`;
  }
  axes.forEach((ax, i) => {
    const x2 = cx + R * Math.cos(angle(i)), y2 = cy + R * Math.sin(angle(i));
    s += `<line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="var(--grid)" stroke-width="1"/>`;
    const lx = cx + (R + 14) * Math.cos(angle(i)), ly = cy + (R + 14) * Math.sin(angle(i));
    const anchor = Math.abs(Math.cos(angle(i))) < 0.3 ? "middle" : Math.cos(angle(i)) > 0 ? "start" : "end";
    s += txt(lx, ly + 4, truncate(ax, 18), { size: 11, fill: "var(--ink-2)", anchor });
  });
  seriesNames.forEach((name, si) => {
    const color = name === null ? "var(--c2)" : theme.palette[si % theme.palette.length];
    const verts = axes
      .map((ax, i) => {
        const p = points.find((q) => q.label === ax && (name === null || q.series === name));
        if (!p) return null;
        const r = (p.value / axisMax[ax]) * R;
        return { x: cx + r * Math.cos(angle(i)), y: cy + r * Math.sin(angle(i)), ax, value: p.value, unit: p.unit };
      })
      .filter(Boolean);
    if (verts.length < 3) return; // not enough vertices for a polygon
    s += `<polygon points="${verts.map((v) => `${v.x},${v.y}`).join(" ")}" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="2"/>`;
    for (const v of verts) {
      s += `<circle cx="${v.x}" cy="${v.y}" r="2.8" fill="${color}"/>`;
      s += hitDot(v.x, v.y, `${name ? name + " · " : ""}${v.ax} — ${formatValue(v.value, v.unit)}`, 8);
    }
  });
  return wrap(h, s);
}

// ---- Polar area (Nightingale rose: equal angles, radius ∝ value) --------------
function polarChart(points, theme = DEFAULT_THEME) {
  const data = points.filter((p) => p.value > 0);
  if (!data.length) return null;
  const rows = Math.max(data.length, 4);
  const h = Math.max(280, 40 + rows * 24);
  const cx = 165, cy = h / 2;
  const Rmax = Math.min(118, h / 2 - 16);
  const max = Math.max(...data.map((d) => d.value));
  let a = -Math.PI / 2;
  let s = "";
  for (const f of [0.5, 1]) s += `<circle cx="${cx}" cy="${cy}" r="${f * Rmax}" fill="none" stroke="var(--grid)" stroke-width="1"/>`;
  data.forEach((d, i) => {
    const a2 = a + (2 * Math.PI) / data.length;
    const r = 22 + (d.value / max) * (Rmax - 22);
    s += slicePath(cx, cy, r, 0, a, a2, theme.palette[i % theme.palette.length], `${d.label} — ${formatValue(d.value, d.unit)}`);
    a = a2;
  });
  let ly = cy - data.length * 11 + 6;
  data.forEach((d, i) => {
    s += `<rect x="338" y="${ly - 10}" width="11" height="11" rx="2.5" fill="${theme.palette[i % theme.palette.length]}"/>`;
    s += txt(356, ly, truncate(d.label, 30), { size: theme.legendSize ?? 12.5, fill: "var(--ink-2)" });
    s += txt(702, ly, barLabel(d.value, d.unit), { size: 11.5, anchor: "end", mono: true, weight: 600 });
    ly += 23;
  });
  return wrap(h, s);
}

/**
 * Render a chart spec to an <svg> string, or null if the shape can't be drawn
 * honestly (caller falls back to a table). `points` carry resolved values:
 * { label, value, unit, series?, x_value?, x_unit? }. Two or more distinct
 * `series` names switch line → multi-line (dual-axis when exactly two units)
 * and bar → grouped bars; scatter plots x_value vs value; radar normalizes per
 * axis; polar is a Nightingale rose.
 *
 * `overrides` (optional, from a user Format control) restyle the chart without
 * touching its data:
 *   { palette?: string[]      // series/bar/line/slice colors, in palette order
 *     axisFontSize?: number   // sizes BOTH axes (back-compat alias)
 *     xAxisFontSize?: number  // bottom-axis tick-label pt (values or categories)
 *     yAxisFontSize?: number  // left-axis tick-label pt
 *     legendFontSize?: number // legend / slice-label text pt
 *     multiColorBars?: boolean // single-series bar: a different palette color per bar
 *     barThickness?: number }  // bar-height multiplier, 1 = unchanged (clamped 0.25–3)
 * Omitted/empty → design defaults, and the output is byte-identical to before.
 * Cosmetic only — never affects which values are drawn, so it can't impact the
 * accuracy guarantee.
 */
export function renderChart(spec, overrides = {}) {
  const points = (spec.points || []).filter((p) => p && typeof p.value === "number" && !Number.isNaN(p.value));
  if (!points.length) return null;
  // Negative values can't be drawn honestly on these zero-based axes (a negative bar
  // clamps to a 2px stub; a negative line/scatter point plots off-canvas). Fall back to
  // the table, which shows the real, correctly-signed numbers.
  if (points.some((p) => p.value < 0 || (typeof p.x_value === "number" && p.x_value < 0))) return null;
  const pos = (v) => (typeof v === "number" && v > 0 ? v : null);
  const bothAxes = pos(overrides.axisFontSize); // back-compat alias: sizes both axes at once
  const thick = pos(overrides.barThickness);
  const theme = {
    palette: (Array.isArray(overrides.palette) && overrides.palette.length ? overrides.palette : PALETTE).map(
      (c, i) => safeColor(c, PALETTE[i % PALETTE.length])
    ),
    xAxisSize: pos(overrides.xAxisFontSize) ?? bothAxes, // null → call site's own default
    yAxisSize: pos(overrides.yAxisFontSize) ?? bothAxes,
    legendSize: pos(overrides.legendFontSize), // null → call site's own default
    multiColorBars: !!overrides.multiColorBars,
    barThickness: thick != null ? Math.max(0.25, Math.min(3, thick)) : 1,
  };
  const seriesNames = [...new Set(points.map((p) => p.series).filter((v) => typeof v === "string" && v))];
  const multi = seriesNames.length >= 2;
  switch (spec.chart_type) {
    case "bar":
      return multi ? groupedBarChart(points, seriesNames, theme) : barChart(points, theme);
    case "line":
      return multi ? multiLineChart(points, seriesNames, theme) : lineChart(points, theme);
    case "pie":
      return pieChart(points, false, theme); // slices are one-dimensional; series doesn't apply
    case "doughnut":
      return pieChart(points, true, theme);
    case "scatter":
      return scatterChart(points, seriesNames, theme);
    case "radar":
      return radarChart(points, seriesNames, theme);
    case "polar":
      return polarChart(points, theme);
    default:
      return null; // unknown type — AnswerView falls back to a table
  }
}
