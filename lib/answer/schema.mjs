// The structured-answer contract.
//
// Accuracy rule made structural: every number in an answer is a CLAIM bound to a
// GROUNDING datum (an internal dataset record or an authoritative resolver value).
// Content blocks reference claims by id and never carry raw numbers, so the whole
// answer is grounded by construction and the verifier can check it mechanically.

import { z } from "zod";

// A grounded fact the answer is allowed to use. Built by the retrieval layer.
export const GroundingDatumSchema = z.object({
  id: z.string(),
  label: z.string(),
  value: z.number().nullable(),
  unit: z.string().optional(),
  source: z.string(), // "census" | "bea" | "bls" | "fred" | "lcda-internal" | "unavailable"
  source_name: z.string(),
  source_url: z.string().optional(),
  as_of: z.string().optional(),
  sourced: z.boolean().optional(), // false for uncited LCDA marketing figures
  internal_value: z.number().nullable().optional(), // conflicting LCDA figure, for transparency
  note: z.string().optional(),
});

// Every number the answer states. `value` must match its grounding datum.
export const ClaimSchema = z.object({
  id: z.string(), // e.g. "c1"
  label: z.string(),
  value: z.number().nullable(),
  unit: z.string().optional(),
  grounding_id: z.string(), // must reference a GroundingDatum.id
});

// Blocks reference claims by id (tokens "{{c1}}" in prose, claim_id in charts/tables).
const TextBlock = z.object({ type: z.literal("text"), text: z.string() });
const CalloutBlock = z.object({
  type: z.literal("callout"),
  variant: z.enum(["info", "warning", "success"]).default("info"),
  text: z.string(),
});
// `series` groups points into one line (line chart) or one color (grouped bars):
// e.g. {label:"2021", series:"Liberty", …} + {label:"2021", series:"Chatham", …}.
// Optional — absent series means a single-series chart, exactly as before.
// `x_claim_id` is for SCATTER charts only: the point's x-value as a second
// verified claim (claim_id stays the y-value), e.g. income (y) vs population (x).
const ChartPoint = z.object({ label: z.string(), claim_id: z.string(), series: z.string().optional(), x_claim_id: z.string().optional() });
const ChartBlock = z.object({
  type: z.literal("chart"),
  chart_type: z.enum(["bar", "line", "pie", "doughnut", "radar", "scatter", "polar"]),
  title: z.string(),
  source_note: z.string().optional(),
  // Optional semantic names for what each axis/grouping IS (e.g. "Year", "County",
  // "Median household income"). Used as CSV column headers on export; purely
  // descriptive labels, never data. Absent → the export falls back to heuristics.
  x_label: z.string().optional(), // what the point labels represent (x axis / category)
  series_label: z.string().optional(), // what the series grouping represents
  value_label: z.string().optional(), // what the value (claim) represents
  points: z.array(ChartPoint),
});
const TableCell = z.union([z.object({ claim_id: z.string() }), z.object({ text: z.string() })]);
const TableBlock = z.object({
  type: z.literal("table"),
  title: z.string(),
  columns: z.array(z.string()),
  rows: z.array(z.array(TableCell)),
  source_note: z.string().optional(),
});

// Map markers are REFERENCES, never coordinates: the model may only point at a
// location id returned by a tool (a GIS property or a geocode result). The server
// resolves ids to lat/long after verification, so a location can no more be
// invented than a number can. resolved_markers is server-written (finalize), and
// anything the model tries to put there is stripped before resolution.
const MapMarker = z.object({
  location_id: z.string(), // must reference a registered location (locN)
  label: z.string().optional(), // optional display override
});
const MapBlock = z.object({
  type: z.literal("map"),
  title: z.string(),
  markers: z.array(MapMarker).min(1),
  source_note: z.string().optional(),
  resolved_markers: z.array(z.any()).optional(), // server-side output, not model input
});

// Choropleth areas are REFERENCES like map markers: the model may only point at
// an area id a tool registered (a county/ZCTA whose data it actually fetched),
// and each area's shading value must be a verified claim. The server attaches
// authoritative Census boundary geometry and the color scale AFTER verification
// (resolved_areas/legend) — geometry and colors can no more be invented than
// numbers can.
const ChoroplethArea = z.object({
  area_id: z.string(), // must reference a registered area (aN)
  claim_id: z.string(), // the verified value that shades this area
  label: z.string().optional(), // optional display override
});
const ChoroplethBlock = z.object({
  type: z.literal("choropleth"),
  title: z.string(),
  areas: z.array(ChoroplethArea).min(1),
  source_note: z.string().optional(),
  resolved_areas: z.array(z.any()).optional(), // server-side output, not model input
  legend: z.any().optional(), // server-side output (min/max/unit for the color ramp)
});

export const BlockSchema = z.discriminatedUnion("type", [
  TextBlock,
  CalloutBlock,
  ChartBlock,
  TableBlock,
  MapBlock,
  ChoroplethBlock,
]);

// What the composer (Claude, or a mock) must output.
export const ComposedAnswerSchema = z.object({
  summary: z.string(),
  blocks: z.array(BlockSchema).default([]),
  claims: z.array(ClaimSchema).default([]),
  data_gaps: z.array(z.string()).default([]), // requested things the data didn't cover
});

export function validateComposed(obj) {
  const r = ComposedAnswerSchema.safeParse(obj);
  if (r.success) return { ok: true, data: r.data, errors: [] };
  return {
    ok: false,
    data: null,
    errors: r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
  };
}
