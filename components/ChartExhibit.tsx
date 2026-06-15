"use client";

// Chart exhibit with a "Format" control that restyles a chart and PERSISTS the
// styling. The chart is rendered by the same pure renderer the server uses
// (lib/render/svg.mjs), so it's identical to the server output for a given style.
//
// What the control changes is COSMETIC ONLY — series/slice/bar colors, per-axis
// text size, multi-color bars, and bar thickness. It never touches the data:
// `points` arrive already resolved from verified claims (AnswerView maps them),
// and the overrides only restyle. The accuracy guarantee is therefore untouched —
// the verifier gate runs on the answer, not on these display tweaks.
//
// Persistence: when `editable` and a `messageId` are present, changes are saved
// (debounced) to /api/chart-style, keyed by (messageId, blockIndex). Reset clears
// the saved styling. The read-only share view passes editable=false: it still
// renders the owner's saved styling but shows no control, so viewers can't change
// it. Initial state is exactly `savedStyle`, so the server render and the first
// client render match (no hydration mismatch).

import { useEffect, useRef, useState } from "react";
// @ts-ignore — JS module (browser-safe: no Node APIs)
import { renderChart } from "@/lib/render/svg.mjs";
// @ts-ignore — JS module
import { formatValue } from "@/lib/render/format.mjs";
// @ts-ignore — JS module (browser-safe export helpers; no external deps)
import { chartToCSV, chartSvgToPngBlob, downloadBlob, safeFilename } from "@/lib/export/chart-export.mjs";

type Point = { label: string; value: number; unit?: string; series?: string; x_value?: number; x_unit?: string };
type Style = {
  palette?: string[];
  xAxisFontSize?: number;
  yAxisFontSize?: number;
  legendFontSize?: number;
  multiColorBars?: boolean;
  barThickness?: number;
  title?: string;
  titleFontSize?: number;
};

const X_DEFAULT = 10.5; // bottom-axis tick size across charts (mirrors renderer defaults)
const BAR_Y_DEFAULT = 12.5; // a bar chart's left labels are category names (12.5); other charts' left ticks are 10.5
const TITLE_DEFAULT = 15; // .exhibit__title font-size in globals.css
const AXIS_MIN = 8, AXIS_MAX = 18, AXIS_STEP = 0.5;
const TITLE_MIN = 11, TITLE_MAX = 30, TITLE_STEP = 0.5;
const THICK_MIN = 0.5, THICK_MAX = 2, THICK_STEP = 0.1;
const AXES_CHARTS = new Set(["bar", "line", "scatter"]); // charts whose tick labels honor the axis-size controls
const PIE_LIKE = new Set(["pie", "doughnut", "polar"]); // charts whose legend is the slice-label list

function distinctSeries(points: Point[]): string[] {
  return [...new Set(points.map((p) => p.series).filter((s): s is string => typeof s === "string" && !!s))];
}

// Which color "slots" the renderer reads, in palette order — mirrors lib/render/svg.mjs.
// 2+ series → one per series; pie/doughnut/polar → one per positive slice; a lone
// line → palette[1]; a lone bar → palette[0], unless "multi-color bars" is on, in
// which case each bar is its own slot (indexed by data order, matching the renderer).
function colorSlots(chartType: string, points: Point[], multiColorBars: boolean): { label: string; index: number }[] {
  const series = distinctSeries(points);
  if (chartType === "pie" || chartType === "doughnut" || chartType === "polar") {
    return points.filter((p) => typeof p.value === "number" && p.value > 0).map((p, i) => ({ label: p.label, index: i }));
  }
  if (series.length >= 2) return series.map((s, i) => ({ label: s, index: i }));
  if (chartType === "line") return [{ label: "Line color", index: 1 }];
  if (chartType === "bar") {
    return multiColorBars ? points.map((p, i) => ({ label: p.label, index: i })) : [{ label: "Bar color", index: 0 }];
  }
  return [];
}

// A font-size control: a range slider flanked by −/+ buttons that nudge the value
// by one `step` (0.5px), clamped to [min,max] and snapped to the step grid. `value`
// undefined means "unset" → shows `def`. Used for the axis, title, and legend sizes.
function StepSlider({
  value,
  def,
  min,
  max,
  step,
  onSet,
  onStep,
  tag,
}: {
  value: number | undefined;
  def: number;
  min: number;
  max: number;
  step: number;
  onSet: (v: number) => void; // absolute (from the range drag)
  onStep: (delta: number) => void; // ± nudge applied against the latest value
  tag?: string;
}) {
  const cur = value ?? def;
  return (
    <div className="fmt-axis">
      {tag ? <span className="fmt-axis__tag">{tag}</span> : null}
      <button type="button" className="fmt-step" aria-label="Decrease" disabled={cur <= min} onClick={() => onStep(-step)}>
        −
      </button>
      <input type="range" min={min} max={max} step={step} value={cur} onChange={(e) => onSet(Number(e.target.value))} />
      <button type="button" className="fmt-step" aria-label="Increase" disabled={cur >= max} onClick={() => onStep(step)}>
        +
      </button>
      <span className="fmt-axis__val">{cur.toFixed(1)}px</span>
    </div>
  );
}

export default function ChartExhibit({
  chartType,
  title,
  points,
  messageId,
  blockIndex,
  savedStyle,
  editable = true,
  xLabel,
  seriesLabel,
  valueLabel,
}: {
  chartType: string;
  title: string;
  points: Point[];
  messageId?: string;
  blockIndex: number;
  savedStyle?: Style;
  editable?: boolean;
  // Semantic CSV column names from the answer engine (optional).
  xLabel?: string;
  seriesLabel?: string;
  valueLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<Style>(savedStyle || {});
  // Hover tooltip (always on, including the read-only share view). null = hidden.
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);
  // Transient export feedback (only shown on failure; success is the download itself).
  const [note, setNote] = useState("");
  // Export ▾ menu (in the footer) open state.
  const [exportOpen, setExportOpen] = useState(false);
  // Default palette hexes from the page's CSS vars (--c1..--c6), client-side only.
  // Seeds the pickers and fills slots the user hasn't touched.
  const [seeds, setSeeds] = useState<string[] | null>(null);
  const mounted = useRef(false);
  const hostRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = getComputedStyle(document.documentElement);
    const read = (n: string) => root.getPropertyValue(n).trim();
    setSeeds([read("--c1"), read("--c2"), read("--c3"), read("--c4"), read("--c5"), read("--c6")]);
  }, []);

  // Persist style changes (debounced). Skips the initial mount so loading a saved
  // style doesn't immediately re-save it. Only saves when editable + messageId.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!editable || !messageId) return;
    const t = setTimeout(() => {
      fetch("/api/chart-style", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, blockIndex, style }),
      }).catch(() => {
        /* styling is cosmetic — a failed save is not worth interrupting the user */
      });
    }, 500);
    return () => clearTimeout(t);
  }, [style, editable, messageId, blockIndex]);

  const series = distinctSeries(points);
  const isBar = chartType === "bar";
  const singleBar = isBar && series.length < 2;
  const hasAxis = AXES_CHARTS.has(chartType);
  const hasLegend = series.length >= 2 || PIE_LIKE.has(chartType);
  const yDefault = isBar ? BAR_Y_DEFAULT : X_DEFAULT;
  const legendDefault = PIE_LIKE.has(chartType) ? 12.5 : 11.5;
  const slots = colorSlots(chartType, points, !!style.multiColorBars);

  // Effective (possibly edited) title + its size — used for the on-page heading AND
  // the PNG export, so what you see is what you export.
  const effectiveTitle = style.title ?? title;
  const titleSize = style.titleFontSize ?? TITLE_DEFAULT;

  const svg: string | null = renderChart({ chart_type: chartType, points }, style);
  // Every chart can at least edit its title, so Format is available whenever the
  // chart rendered and we're in an editable (non-share) view.
  const canFormat = !!svg && editable;
  const dirty = Object.keys(style).length > 0;

  const seedAt = (i: number) => (seeds ? seeds[i % seeds.length] : "#000000");
  const swatchValue = (i: number) => style.palette?.[i] ?? seedAt(i);

  // Drop keys that equal their default so the saved style stays minimal and "dirty"
  // (and thus Reset's visibility) stays accurate. An empty style clears the row.
  const prune = (s: Style): Style => {
    const out: Style = { ...s };
    if (out.multiColorBars === false) delete out.multiColorBars;
    if (out.barThickness === 1) delete out.barThickness;
    if (out.xAxisFontSize === X_DEFAULT) delete out.xAxisFontSize;
    if (out.yAxisFontSize === yDefault) delete out.yAxisFontSize;
    if (out.legendFontSize === legendDefault) delete out.legendFontSize;
    if (out.titleFontSize === TITLE_DEFAULT) delete out.titleFontSize;
    if (out.title === title) delete out.title; // an edit back to the original isn't an override
    if (Array.isArray(out.palette) && out.palette.length === 0) delete out.palette;
    return out;
  };

  const setColor = (index: number, color: string) =>
    setStyle((prev) => {
      const upto = Math.max(index, prev.palette ? prev.palette.length - 1 : 0, slots.length ? Math.max(...slots.map((s) => s.index)) : 0);
      const pal: string[] = [];
      for (let i = 0; i <= upto; i++) pal[i] = prev.palette?.[i] ?? seedAt(i);
      pal[index] = color;
      return prune({ ...prev, palette: pal });
    });

  const setKey = (key: keyof Style, v: number | boolean | string) => setStyle((prev) => prune({ ...prev, [key]: v }));
  // Nudge a numeric size by ±delta against the LATEST value (functional update, so
  // rapid clicks accumulate), clamped to [min,max] and snapped to the 0.5 grid.
  const bumpKey = (key: keyof Style, delta: number, def: number, min: number, max: number) =>
    setStyle((prev) => {
      const base = typeof prev[key] === "number" ? (prev[key] as number) : def;
      const next = Math.max(min, Math.min(max, Math.round((base + delta) / 0.5) * 0.5));
      return prune({ ...prev, [key]: next });
    });
  const reset = () => setStyle({});

  // Export is a read affordance (available in the share view too). CSV is the data;
  // PNG is the rendered chart. Both reuse already-verified values — nothing is
  // re-derived. Failures surface a brief plain-English note (and log for the operator).
  const flashNote = (msg: string) => {
    setNote(msg);
    window.setTimeout(() => setNote(""), 4000);
  };
  const exportCSV = () => {
    setExportOpen(false);
    try {
      const csv = chartToCSV(points, { xLabel, seriesLabel, valueLabel, title: effectiveTitle });
      // Lead with a UTF-8 BOM so Excel reads non-ASCII labels correctly.
      downloadBlob(new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }), safeFilename(effectiveTitle, "csv"));
    } catch (e) {
      console.error("[export] CSV failed:", e);
      flashNote("Couldn’t export CSV.");
    }
  };
  const exportPNG = async () => {
    setExportOpen(false);
    const svgEl = hostRef.current?.querySelector("svg.exhibit__svg");
    if (!svgEl) return;
    try {
      const blob = await chartSvgToPngBlob(svgEl, { title: effectiveTitle, titleFontSize: titleSize });
      downloadBlob(blob, safeFilename(effectiveTitle, "png"));
    } catch (e) {
      console.error("[export] PNG failed:", e);
      flashNote("Couldn’t export PNG — try again.");
    }
  };

  // Close the Export menu on a click/tap anywhere outside it.
  useEffect(() => {
    if (!exportOpen) return;
    const onDocDown = (e: Event) => {
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) setExportOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown, { passive: true });
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, [exportOpen]);

  // Show the tooltip for whatever tagged data point is at (clientX, clientY), or
  // clear it if there's none there. Shared by hover (mouse) and tap (touch). The
  // renderer marks each point with data-tip; coordinates are relative to the host.
  const showTipAt = (target: Element | null, clientX: number, clientY: number) => {
    const host = hostRef.current;
    if (!host) return;
    const text = target?.closest("[data-tip]")?.getAttribute("data-tip");
    if (!text) {
      setTip((cur) => (cur ? null : cur)); // clear if showing; no-op render otherwise
      return;
    }
    const r = host.getBoundingClientRect();
    setTip({ text, x: clientX - r.left, y: clientY - r.top });
  };

  // Desktop: hover moves the tooltip, leaving the chart hides it.
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse") return; // touch/pen handled on tap, not drag
    showTipAt(e.target as Element, e.clientX, e.clientY);
  };
  const onPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") setTip(null); // a touch "leave" fires on lift — don't hide the tapped tip
  };
  // Mobile/pen: tap a data point to show its value; tap empty chart area to clear.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse") return;
    showTipAt(e.target as Element, e.clientX, e.clientY);
  };
  // If a scroll gesture starts on a point, drop the tip instead of leaving it stuck.
  const onPointerCancel = () => setTip(null);

  // A tap anywhere outside this chart dismisses a (touch-shown) tooltip.
  useEffect(() => {
    if (!tip) return;
    const onDocDown = (e: Event) => {
      if (hostRef.current && !hostRef.current.contains(e.target as Node)) setTip(null);
    };
    document.addEventListener("pointerdown", onDocDown, { passive: true });
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, [tip]);

  return (
    <figure className="exhibit">
      <div className="exhibit__head exhibit__head--tools">
        <div className="exhibit__title" style={{ fontSize: titleSize }}>
          {effectiveTitle}
        </div>
        {/* Format (the editing toggle) lives in the header; export lives in the
            footer below the chart, so the two functions read as distinct. */}
        {canFormat ? (
          <div className="exhibit__actions">
            <button
              type="button"
              className={`fmt-btn${open ? " fmt-btn--active" : ""}`}
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
              title="Change colors, axis text size, and bar style — saved with this chart"
            >
              Format
            </button>
          </div>
        ) : null}
      </div>

      {open && canFormat ? (
        <div className="fmt-panel">
          {slots.length > 0 ? (
            <div className="fmt-group">
              <span className="fmt-group__label">Colors</span>
              {singleBar ? (
                <label className="fmt-check">
                  <input type="checkbox" checked={!!style.multiColorBars} onChange={(e) => setKey("multiColorBars", e.target.checked)} />
                  <span>Multi-color bars</span>
                </label>
              ) : null}
              <div className="fmt-swatches">
                {slots.map((s) => (
                  <label className="fmt-swatch" key={s.index} title={s.label}>
                    <input type="color" value={swatchValue(s.index)} onChange={(e) => setColor(s.index, e.target.value)} />
                    <span className="fmt-swatch__name">{s.label}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {isBar ? (
            <div className="fmt-group">
              <span className="fmt-group__label">Bar thickness</span>
              <div className="fmt-axis">
                <input
                  type="range"
                  min={THICK_MIN}
                  max={THICK_MAX}
                  step={THICK_STEP}
                  value={style.barThickness ?? 1}
                  onChange={(e) => setKey("barThickness", Number(e.target.value))}
                />
                <span className="fmt-axis__val">{(style.barThickness ?? 1).toFixed(1)}×</span>
              </div>
            </div>
          ) : null}

          {hasAxis ? (
            <div className="fmt-group">
              <span className="fmt-group__label">Axis text size</span>
              <StepSlider tag="X" value={style.xAxisFontSize} def={X_DEFAULT} min={AXIS_MIN} max={AXIS_MAX} step={AXIS_STEP} onSet={(v) => setKey("xAxisFontSize", v)} onStep={(d) => bumpKey("xAxisFontSize", d, X_DEFAULT, AXIS_MIN, AXIS_MAX)} />
              <StepSlider tag="Y" value={style.yAxisFontSize} def={yDefault} min={AXIS_MIN} max={AXIS_MAX} step={AXIS_STEP} onSet={(v) => setKey("yAxisFontSize", v)} onStep={(d) => bumpKey("yAxisFontSize", d, yDefault, AXIS_MIN, AXIS_MAX)} />
            </div>
          ) : null}

          <div className="fmt-group">
            <span className="fmt-group__label">Chart title</span>
            <input
              type="text"
              className="fmt-input"
              value={effectiveTitle}
              placeholder="Chart title"
              onChange={(e) => setKey("title", e.target.value)}
            />
            <StepSlider tag="Aa" value={style.titleFontSize} def={TITLE_DEFAULT} min={TITLE_MIN} max={TITLE_MAX} step={TITLE_STEP} onSet={(v) => setKey("titleFontSize", v)} onStep={(d) => bumpKey("titleFontSize", d, TITLE_DEFAULT, TITLE_MIN, TITLE_MAX)} />
          </div>

          {hasLegend ? (
            <div className="fmt-group">
              <span className="fmt-group__label">Legend text size</span>
              <StepSlider value={style.legendFontSize} def={legendDefault} min={AXIS_MIN} max={AXIS_MAX} step={AXIS_STEP} onSet={(v) => setKey("legendFontSize", v)} onStep={(d) => bumpKey("legendFontSize", d, legendDefault, AXIS_MIN, AXIS_MAX)} />
            </div>
          ) : null}

          {dirty ? (
            <button type="button" className="fmt-reset" onClick={reset}>
              Reset
            </button>
          ) : null}
        </div>
      ) : null}

      {svg ? (
        <div
          ref={hostRef}
          className="exhibit__body chart-host"
          onPointerMove={onPointerMove}
          onPointerLeave={onPointerLeave}
          onPointerDown={onPointerDown}
          onPointerCancel={onPointerCancel}
        >
          <div dangerouslySetInnerHTML={{ __html: svg }} />
          {tip ? (
            <div className="chart-tip" style={{ left: tip.x, top: tip.y }}>
              {tip.text}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="exhibit__body">
          <table className="data-table">
            <thead>
              <tr>
                <th>Item</th>
                <th style={{ textAlign: "right" }}>Value</th>
              </tr>
            </thead>
            <tbody>
              {points.map((p, i) => (
                <tr key={i}>
                  <td>{p.series ? `${p.label} — ${p.series}` : p.label}</td>
                  <td className="num">{formatValue(p.value, p.unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Export lives in its own footer — an output action, distinct from the
          Format toggle in the header. Available in the share view too. */}
      <div className="exhibit__foot">
        {note ? (
          <span className="exhibit__note" role="status">
            {note}
          </span>
        ) : null}
        <div className="export" ref={exportRef}>
          <button
            type="button"
            className="export__btn"
            aria-haspopup="menu"
            aria-expanded={exportOpen}
            onClick={() => setExportOpen((v) => !v)}
            title="Download this chart"
          >
            <span aria-hidden>⤓</span> Export <span className="export__caret" aria-hidden>▾</span>
          </button>
          {exportOpen ? (
            <div className="export__menu" role="menu">
              {svg ? (
                <button type="button" role="menuitem" className="export__item" onClick={exportPNG}>
                  PNG image
                </button>
              ) : null}
              <button type="button" role="menuitem" className="export__item" onClick={exportCSV}>
                CSV data
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </figure>
  );
}
