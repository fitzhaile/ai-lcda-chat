"use client";

// Client-side chart exhibit with an EPHEMERAL "Format" control. The chart itself
// is rendered by the same pure renderer the server uses (lib/render/svg.mjs), so
// what you see is identical to the server output until you change something here.
//
// What the Format control can change is COSMETIC ONLY — series/slice colors and
// the axis tick-label size. It never touches the data: `points` arrive already
// resolved from verified claims (AnswerView maps them), and the overrides we pass
// to renderChart only restyle. There is no persistence — a reload returns the
// chart to its default styling. This keeps the accuracy guarantee untouched: the
// verifier gate runs on the answer, not on these display tweaks.

import { useEffect, useState } from "react";
// @ts-ignore — JS module (browser-safe: no Node APIs)
import { renderChart } from "@/lib/render/svg.mjs";
// @ts-ignore — JS module
import { formatValue } from "@/lib/render/format.mjs";

type Point = { label: string; value: number; unit?: string; series?: string; x_value?: number; x_unit?: string };

const DEFAULT_AXIS = 10.5; // mirrors DEFAULT_THEME.axisSize in lib/render/svg.mjs
const AXIS_MIN = 8;
const AXIS_MAX = 18;
const AXES_CHARTS = new Set(["bar", "line", "scatter"]); // only these draw axis ticks that honor axisFontSize

// Which color "slots" the renderer reads, in palette order — mirrors the logic in
// lib/render/svg.mjs so each picker maps to exactly the color that chart actually
// uses: 2+ series → one color per series; pie/doughnut/polar → one per positive
// slice (in render order); a lone bar → palette[0]; a lone line → palette[1].
// Single-series scatter/radar keep a fixed accent and expose no color pickers.
function colorSlots(chartType: string, points: Point[]): { label: string; index: number }[] {
  const series = [...new Set(points.map((p) => p.series).filter((s): s is string => typeof s === "string" && !!s))];
  if (chartType === "pie" || chartType === "doughnut" || chartType === "polar") {
    return points.filter((p) => typeof p.value === "number" && p.value > 0).map((p, i) => ({ label: p.label, index: i }));
  }
  if (series.length >= 2) return series.map((s, i) => ({ label: s, index: i }));
  if (chartType === "line") return [{ label: "Line color", index: 1 }];
  if (chartType === "bar") return [{ label: "Bar color", index: 0 }];
  return [];
}

export default function ChartExhibit({ chartType, title, points }: { chartType: string; title: string; points: Point[] }) {
  const [open, setOpen] = useState(false);
  // Sparse, ephemeral overrides keyed by palette index; axis size null = default.
  const [colors, setColors] = useState<Record<number, string>>({});
  const [axisSize, setAxisSize] = useState<number | null>(null);
  // Default palette hexes resolved from the page's CSS vars (--c1..--c6), client-
  // side only. Used to seed the pickers AND to fill the slots the user hasn't
  // touched, so changing one color doesn't blank out the others.
  const [seeds, setSeeds] = useState<string[] | null>(null);

  useEffect(() => {
    const root = getComputedStyle(document.documentElement);
    const read = (n: string) => root.getPropertyValue(n).trim();
    setSeeds([read("--c1"), read("--c2"), read("--c3"), read("--c4"), read("--c5"), read("--c6")]);
  }, []);

  const slots = colorSlots(chartType, points);
  const hasAxis = AXES_CHARTS.has(chartType);
  const hasColorOverride = Object.keys(colors).length > 0;

  // Build the overrides object. Empty {} when nothing is changed → byte-identical
  // to the server render (no hydration mismatch, same var()-based SVG).
  const overrides: { palette?: string[]; axisFontSize?: number } = {};
  if (hasColorOverride && seeds) {
    const maxIndex = Math.max(...slots.map((s) => s.index), ...Object.keys(colors).map(Number));
    const palette: string[] = [];
    for (let i = 0; i <= maxIndex; i++) palette[i] = colors[i] ?? seeds[i % seeds.length];
    overrides.palette = palette;
  }
  if (axisSize != null) overrides.axisFontSize = axisSize;

  const svg: string | null = renderChart({ chart_type: chartType, points }, overrides);
  const canFormat = !!svg && (slots.length > 0 || hasAxis);
  const dirty = hasColorOverride || axisSize != null;

  const swatchValue = (index: number) => colors[index] ?? (seeds ? seeds[index % seeds.length] : "#000000");

  return (
    <figure className="exhibit">
      <div className="exhibit__head exhibit__head--tools">
        <div className="exhibit__title">{title}</div>
        {canFormat ? (
          <button
            type="button"
            className={`fmt-btn${open ? " fmt-btn--active" : ""}`}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
            title="Change colors and axis text size (display only — not saved)"
          >
            Format
          </button>
        ) : null}
      </div>

      {open && canFormat ? (
        <div className="fmt-panel">
          {slots.length > 0 ? (
            <div className="fmt-group">
              <span className="fmt-group__label">Colors</span>
              <div className="fmt-swatches">
                {slots.map((s) => (
                  <label className="fmt-swatch" key={s.index} title={s.label}>
                    <input
                      type="color"
                      value={swatchValue(s.index)}
                      onChange={(e) => setColors((prev) => ({ ...prev, [s.index]: e.target.value }))}
                    />
                    <span className="fmt-swatch__name">{s.label}</span>
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          {hasAxis ? (
            <div className="fmt-group">
              <span className="fmt-group__label">Axis text size</span>
              <div className="fmt-axis">
                <input
                  type="range"
                  min={AXIS_MIN}
                  max={AXIS_MAX}
                  step={0.5}
                  value={axisSize ?? DEFAULT_AXIS}
                  onChange={(e) => setAxisSize(Number(e.target.value))}
                />
                <span className="fmt-axis__val">{(axisSize ?? DEFAULT_AXIS).toFixed(1)}px</span>
              </div>
            </div>
          ) : null}

          {dirty ? (
            <button
              type="button"
              className="fmt-reset"
              onClick={() => {
                setColors({});
                setAxisSize(null);
              }}
            >
              Reset
            </button>
          ) : null}
        </div>
      ) : null}

      {svg ? (
        <div className="exhibit__body" dangerouslySetInnerHTML={{ __html: svg }} />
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
    </figure>
  );
}
