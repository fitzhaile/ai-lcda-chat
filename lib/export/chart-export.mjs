// Client-side chart export — NO external dependencies.
//
// CSV exports the chart's DATA (the verified, claim-bound values already drawn);
// PNG rasterizes the rendered SVG. Both reuse what ChartExhibit already has, so
// nothing is re-derived or fabricated.
//
// The CSV helpers (chartToCSV / csvCell / safeFilename) are pure and run in Node
// for tests. The rest (downloadBlob / chartSvgToPngBlob) use browser-only APIs and
// are invoked only in the browser — they touch the DOM inside their bodies, never
// at import time, so importing this module in Node stays safe.

// RFC-4180 cell: quote if it contains a comma, quote, or newline; double any quote.
function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Build a CSV string from resolved chart points. Columns adapt to the data:
 * Label, [Series], [X value, X unit], Value, Unit. Values are RAW numbers (so the
 * spreadsheet can compute on them); units sit in their own column. Returns a header
 * row + one row per point, CRLF-separated (no BOM — the caller adds one for Excel).
 *
 * `labels` carries the chart's semantic column names from the answer engine
 * (xLabel / seriesLabel / valueLabel) — e.g. "Year", "County", "Median household
 * income". Each falls back when absent: the value column to the chart title, the
 * label column to "Year" when every label is a year else "Label", series to "Series".
 */
export function chartToCSV(points, labels = {}) {
  const pts = Array.isArray(points) ? points : [];
  const hasSeries = pts.some((p) => typeof p.series === "string" && p.series);
  const hasX = pts.some((p) => typeof p.x_value === "number" && !Number.isNaN(p.x_value));
  const allYears = pts.length > 0 && pts.every((p) => /^(?:19|20)\d{2}$/.test(String(p.label).trim()));
  const labelHeader = labels.xLabel || (allYears ? "Year" : "Label");
  const valueHeader = labels.valueLabel || labels.title || "Value";
  const cols = [labelHeader];
  if (hasSeries) cols.push(labels.seriesLabel || "Series");
  if (hasX) cols.push("X value", "X unit");
  cols.push(valueHeader, "Unit");
  const lines = [cols.map(csvCell).join(",")];
  for (const p of pts) {
    const row = [p.label];
    if (hasSeries) row.push(p.series ?? "");
    if (hasX) row.push(typeof p.x_value === "number" ? p.x_value : "", p.x_unit ?? "");
    row.push(typeof p.value === "number" ? p.value : "", p.unit ?? "");
    lines.push(row.map(csvCell).join(","));
  }
  return lines.join("\r\n");
}

// A filesystem-safe filename from a chart title: keep word chars, dot, hyphen;
// collapse the rest to hyphens; cap length; fall back to "chart".
export function safeFilename(title, ext) {
  const base =
    String(title || "")
      .replace(/[^\p{L}\p{N}.-]+/gu, "-") // keep Unicode letters/numbers (so "café" / "中文标题" survive), dot, hyphen
      .replace(/^[-.]+|[-.]+$/g, "") // trim leading/trailing hyphens AND dots, so "..." doesn't become "....csv"
      .slice(0, 80) || "chart";
  return `${base}.${ext}`;
}

// ---- Browser-only below (DOM APIs used inside function bodies) ----------------

// Trigger a download of a Blob without any library.
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000); // let the download start before revoking
}

// Resolve var(--x) in serialized SVG markup against the live page, so a detached
// SVG (drawn via <img>/canvas, with no access to :root) keeps its real colors.
// Colors resolve to their computed hex; fonts collapse to a safe system stack
// (the exact webfont can't be guaranteed in the rasterizer, and a bare resolved
// family could carry quotes that would break the attribute).
function inlineCssVars(svgMarkup) {
  const cs = getComputedStyle(document.body);
  return svgMarkup.replace(/var\(--([\w-]+)\)/g, (_m, name) => {
    if (name.includes("font")) return "sans-serif";
    const v = cs.getPropertyValue("--" + name).trim().replace(/"/g, "'");
    return v || "#000";
  });
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load the chart image for export."));
    img.src = url;
  });
}

/**
 * Rasterize a rendered chart <svg> to a PNG Blob. Inlines CSS-var colors, draws on
 * a white background at 2× for crispness, and prints the chart title in a band on
 * top so the export is self-describing. Throws with a plain-English message if the
 * browser can't encode the image.
 */
export async function chartSvgToPngBlob(svgEl, opts = {}) {
  const scale = opts.scale ?? 2;
  const vb = (svgEl.getAttribute("viewBox") || "0 0 720 360").split(/\s+/).map(Number);
  const w = vb[2] || 720;
  const h = vb[3] || 360;
  const titleSize = opts.titleFontSize || 15; // honor the chart's (possibly custom) title size
  const titleH = opts.title ? Math.round(titleSize * 2) : 0;

  const clone = svgEl.cloneNode(true);
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(h));
  const markup = inlineCssVars(new XMLSerializer().serializeToString(clone));

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round((h + titleH) * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D context is unavailable in this browser.");
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h + titleH);
  if (opts.title) {
    ctx.fillStyle = "#13222b"; // --ink
    ctx.font = `600 ${titleSize}px system-ui, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillText(String(opts.title), 14, titleH / 2);
  }

  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    ctx.drawImage(await loadImage(url), 0, titleH, w, h);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("The browser could not encode the chart as a PNG."))), "image/png");
  });
}
