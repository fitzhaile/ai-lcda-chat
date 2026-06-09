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
const ChartPoint = z.object({ label: z.string(), claim_id: z.string() });
const ChartBlock = z.object({
  type: z.literal("chart"),
  chart_type: z.enum(["bar", "line", "pie", "doughnut", "radar", "scatter", "polar"]),
  title: z.string(),
  source_note: z.string().optional(),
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

export const BlockSchema = z.discriminatedUnion("type", [
  TextBlock,
  CalloutBlock,
  ChartBlock,
  TableBlock,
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
