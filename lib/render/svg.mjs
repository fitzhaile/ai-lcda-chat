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

const compact = (v, unit) => formatValue(v, unit, { compact: true });
const PALETTE = ["var(--c1)", "var(--c2)", "var(--c3)", "var(--c4)", "var(--c5)", "var(--c6)"];

// Horizontal legend for multi-series charts; wraps onto more rows when needed.
// Returns the svg fragment plus the vertical space it consumed.
function legend(names, x0) {
  let x = x0, y = 14;
  let s = "";
  names.forEach((name, i) => {
    const wEst = 22 + Math.min(String(name).length, 24) * 6.6 + 14;
    if (x + wEst > W - 20 && x > x0) { x = x0; y += 18; }
    s += `<rect x="${x}" y="${y - 9}" width="11" height="11" rx="2.5" fill="${PALETTE[i % PALETTE.length]}"/>`;
    s += txt(x + 16, y + 1, truncate(name, 24), { size: 11.5, fill: "var(--ink-2)" });
    x += wEst;
  });
  return { svg: s, height: y + 12 };
}

// ---- Horizontal bar (ranked) ------------------------------------------------
function barChart(points) {
  const data = points.slice().sort((a, b) => b.value - a.value);
  const rowH = 30;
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
    s += txt(gx, bottom + 16, compact(t, unit), { size: 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  }
  data.forEach((d, i) => {
    const y = padT + i * rowH + 4;
    const bh = rowH - 12;
    const bw = Math.max(2, xv(d.value) - plotX);
    s += `<rect x="${plotX}" y="${y}" width="${bw}" height="${bh}" rx="2.5" fill="var(--c1)"/>`;
    s += txt(labelW, y + bh / 2 + 4, truncate(d.label, 32), { size: 12.5, fill: "var(--ink-2)", anchor: "end" });
    s += txt(plotX + bw + 8, y + bh / 2 + 4, barLabel(d.value, d.unit), {
      size: 11.5, fill: "var(--ink)", anchor: "start", mono: true, weight: 600,
    });
  });
  s += `<line x1="${plotX}" y1="${padT}" x2="${plotX}" y2="${bottom}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Line (time series) -----------------------------------------------------
function lineChart(points) {
  const data = points;
  const h = 300;
  const padL = 56;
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
    s += txt(padL - 9, gy + 3.5, compact(t, unit), { size: 10.5, fill: "var(--ink-3)", anchor: "end", mono: true });
  }
  const area = `M${X(0)},${padT + plotH} ` + data.map((p, i) => `L${X(i)},${Y(p.value)}`).join(" ") + ` L${X(data.length - 1)},${padT + plotH} Z`;
  s += `<path d="${area}" fill="var(--c2)" opacity="0.08"/>`;
  const path = data.map((p, i) => `${i ? "L" : "M"}${X(i)},${Y(p.value)}`).join(" ");
  s += `<path d="${path}" fill="none" stroke="var(--c2)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  data.forEach((p, i) => {
    s += `<circle cx="${X(i)}" cy="${Y(p.value)}" r="3.6" fill="var(--panel)" stroke="var(--c2)" stroke-width="2"/>`;
    s += txt(X(i), h - padB + 20, truncate(p.label, 12), { size: 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  });
  s += `<line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Multi-series line (one line per series, e.g. one per county/ZCTA) -------
function multiLineChart(points, names) {
  const cats = [];
  for (const p of points) if (!cats.includes(p.label)) cats.push(p.label);
  const padL = 56, padR = 22, padB = 42;
  const lg = legend(names, padL);
  const padTop = 10 + lg.height;
  const h = 300 + lg.height;
  const plotW = W - padL - padR;
  const plotH = h - padTop - padB;
  const unit = points.find((p) => p.unit != null)?.unit;
  const max = niceMax(Math.max(...points.map((d) => d.value), 0));
  const X = (i) => padL + (cats.length <= 1 ? plotW / 2 : (i / (cats.length - 1)) * plotW);
  const Y = (v) => padTop + plotH - (max ? (v / max) * plotH : 0);

  let s = lg.svg;
  for (const t of ticks(max, 4)) {
    const gy = Y(t);
    s += `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="var(--grid)" stroke-width="1"/>`;
    s += txt(padL - 9, gy + 3.5, compact(t, unit), { size: 10.5, fill: "var(--ink-3)", anchor: "end", mono: true });
  }
  names.forEach((name, si) => {
    const color = PALETTE[si % PALETTE.length];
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
    cats.forEach((c, i) => {
      const v = byCat.get(c);
      if (typeof v !== "number") return;
      s += `<circle cx="${X(i)}" cy="${Y(v)}" r="3.4" fill="var(--panel)" stroke="${color}" stroke-width="2"/>`;
    });
  });
  cats.forEach((c, i) => {
    s += txt(X(i), h - padB + 20, truncate(c, 12), { size: 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  });
  s += `<line x1="${padL}" y1="${padTop + plotH}" x2="${W - padR}" y2="${padTop + plotH}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Grouped horizontal bars (one color per series within each label group) --
function groupedBarChart(points, names) {
  const groups = [];
  for (const p of points) if (!groups.includes(p.label)) groups.push(p.label);
  const barH = 15, innerGap = 3, groupPad = 12;
  const groupH = names.length * (barH + innerGap) - innerGap + groupPad;
  const labelW = 210, valueW = 70;
  const plotX = labelW + 12;
  const plotW = W - plotX - valueW;
  const lg = legend(names, plotX);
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
    s += txt(gx, bottom + 16, compact(t, unit), { size: 10.5, fill: "var(--ink-3)", anchor: "middle", mono: true });
  }
  const byKey = new Map(points.map((p) => [`${p.label} ${p.series}`, p]));
  groups.forEach((g, gi) => {
    const gy = padT + gi * groupH;
    s += txt(labelW, gy + (groupH - groupPad) / 2 + 4, truncate(g, 32), { size: 12.5, fill: "var(--ink-2)", anchor: "end" });
    names.forEach((name, si) => {
      const p = byKey.get(`${g} ${name}`);
      if (!p) return; // a series missing from this group leaves its slot empty (visible gap, not a guess)
      const y = gy + si * (barH + innerGap);
      const bw = Math.max(2, xv(p.value) - plotX);
      s += `<rect x="${plotX}" y="${y}" width="${bw}" height="${barH}" rx="2" fill="${PALETTE[si % PALETTE.length]}"/>`;
      s += txt(plotX + bw + 7, y + barH / 2 + 3.5, barLabel(p.value, p.unit ?? unit), { size: 10.5, fill: "var(--ink)", anchor: "start", mono: true, weight: 600 });
    });
  });
  s += `<line x1="${plotX}" y1="${padT}" x2="${plotX}" y2="${bottom}" stroke="var(--axis)" stroke-width="1.25"/>`;
  return wrap(h, s);
}

// ---- Pie / doughnut ---------------------------------------------------------
function slicePath(cx, cy, r, ir, a1, a2, fill) {
  const large = a2 - a1 > Math.PI ? 1 : 0;
  const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
  const x2 = cx + r * Math.cos(a2), y2 = cy + r * Math.sin(a2);
  if (ir > 0) {
    const xi1 = cx + ir * Math.cos(a1), yi1 = cy + ir * Math.sin(a1);
    const xi2 = cx + ir * Math.cos(a2), yi2 = cy + ir * Math.sin(a2);
    return `<path d="M${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} L${xi2},${yi2} A${ir},${ir} 0 ${large} 0 ${xi1},${yi1} Z" fill="${fill}" stroke="var(--panel)" stroke-width="1.5"/>`;
  }
  return `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z" fill="${fill}" stroke="var(--panel)" stroke-width="1.5"/>`;
}

function pieChart(points, doughnut) {
  const data = points.filter((p) => p.value > 0);
  const total = data.reduce((a, b) => a + b.value, 0) || 1;
  const rows = Math.max(data.length, 4);
  const h = Math.max(260, 40 + rows * 24);
  const cx = 165, cy = h / 2, r = 108, ir = doughnut ? 60 : 0;
  let a = -Math.PI / 2;
  let s = "";
  data.forEach((d, i) => {
    const a2 = a + (d.value / total) * 2 * Math.PI;
    s += slicePath(cx, cy, r, ir, a, a2, PALETTE[i % PALETTE.length]);
    a = a2;
  });
  if (doughnut) {
    s += txt(cx, cy - 2, compactNumber(total), { size: 22, anchor: "middle", weight: 600, mono: true });
    s += txt(cx, cy + 16, "total", { size: 10.5, anchor: "middle", mono: true, fill: "var(--ink-3)" });
  }
  let ly = cy - data.length * 11 + 6;
  data.forEach((d, i) => {
    const pct = Math.round((d.value / total) * 100);
    s += `<rect x="338" y="${ly - 10}" width="11" height="11" rx="2.5" fill="${PALETTE[i % PALETTE.length]}"/>`;
    s += txt(356, ly, truncate(d.label, 32), { size: 12.5, fill: "var(--ink-2)" });
    s += txt(702, ly, pct + "%", { size: 12, anchor: "end", mono: true, weight: 600 });
    ly += 23;
  });
  return wrap(h, s);
}

/**
 * Render a chart spec to an <svg> string, or null if the type isn't supported
 * yet (caller should fall back to a table). `points` carry resolved values:
 * { label, value, unit, series? }. Two or more distinct `series` names switch
 * line → multi-line and bar → grouped bars (one palette color per series, with
 * a legend); without series the original single-series renderers run unchanged.
 */
export function renderChart(spec) {
  const points = (spec.points || []).filter((p) => p && typeof p.value === "number" && !Number.isNaN(p.value));
  if (!points.length) return null;
  const seriesNames = [...new Set(points.map((p) => p.series).filter((v) => typeof v === "string" && v))];
  const multi = seriesNames.length >= 2;
  switch (spec.chart_type) {
    case "bar":
      return multi ? groupedBarChart(points, seriesNames) : barChart(points);
    case "line":
      return multi ? multiLineChart(points, seriesNames) : lineChart(points);
    case "pie":
      return pieChart(points, false); // slices are one-dimensional; series doesn't apply
    case "doughnut":
      return pieChart(points, true);
    default:
      return null; // radar / scatter / polar — not yet; AnswerView falls back to a table
  }
}
