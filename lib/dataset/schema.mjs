// Single source of truth for the internal LCDA dataset shape.
//
// Defined with zod so both the JavaScript scraper and the (future) TypeScript app
// validate against exactly the same contract. Validation here is deliberately
// LENIENT about formats (we never want to drop a real fact because a URL looked
// odd) but STRICT about structure, so the app can rely on the shape.

import { z } from "zod";

export const DATASET_VERSION = "0.1.0";

/**
 * Provenance travels with every fact so the app can always answer:
 * "where did this come from, how fresh is it, and can we trust the number?"
 * `sourced` is true only when the underlying figure is itself cited to an
 * authority with a date. Most LCDA marketing stats are NOT, and are flagged so
 * the app can hedge or prefer an authoritative external source later.
 */
export const ProvenanceSchema = z.object({
  source: z.string(), // human-readable origin, e.g. "LCDA website (comegrow.global)"
  source_url: z.string().optional(), // the exact page the fact came from
  as_of: z.string().optional(), // ISO date the source page last changed/published, if known
  retrieved_at: z.string(), // ISO datetime this pipeline fetched it
  sourced: z.boolean(), // true only if the source itself cites an authority + date
  note: z.string().optional(), // plain-English caveat, e.g. "marketing figure, no citation"
});

/**
 * A published measurement kept at full fidelity. We store exactly what the site
 * said (`raw`) and a parsed number only when it is unambiguous. Ranges like
 * "15,000–20,000" keep `raw` and leave `value` null so nothing is invented.
 */
export const MeasureSchema = z.object({
  raw: z.string(),
  value: z.number().nullable(),
  unit: z.string().optional(),
});

export const ParkSchema = z.object({
  id: z.string(), // slug id, e.g. "tradeport-east"
  name: z.string(),
  url: z.string().optional(),
  coordinates: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
  acreage_total: MeasureSchema.nullable().optional(),
  acreage_available: MeasureSchema.nullable().optional(),
  highway_access: z.string().optional(),
  drive_time_port: MeasureSchema.nullable().optional(),
  drive_time_airport: MeasureSchema.nullable().optional(),
  certification: z.string().optional(),
  occupants: z.array(z.string()).default([]),
  flyer_url: z.string().optional(),
  description: z.string().optional(),
  provenance: ProvenanceSchema,
});

export const EmployerSchema = z.object({
  name: z.string(),
  sector: z.string().optional(),
  employees: MeasureSchema.nullable().optional(),
  year_arrived: z.number().nullable().optional(),
  url: z.string().optional(),
  provenance: ProvenanceSchema,
});

export const IndicatorSchema = z.object({
  key: z.string(), // stable key, e.g. "median_household_income"
  label: z.string(), // display label, e.g. "Median household income"
  category: z.string().optional(), // e.g. "Income", "Cost of living", "Workforce"
  measure: MeasureSchema,
  provenance: ProvenanceSchema,
});

export const DocumentSchema = z.object({
  url: z.string(),
  title: z.string(),
  section: z.string().optional(), // top-level nav section, if known
  text: z.string(), // cleaned visible text
  word_count: z.number(),
  content_hash: z.string(), // detects changes between scrapes
  provenance: ProvenanceSchema,
});

export const StaffSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  url: z.string().optional(),
});

export const ContactSchema = z.object({
  organization: z.string().optional(),
  address: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  staff: z.array(StaffSchema).default([]),
  provenance: ProvenanceSchema,
});

export const DatasetMetaSchema = z.object({
  scraper_version: z.string(),
  source_site: z.string(),
  scraped_at: z.string(),
  page_count: z.number(),
  notes: z.array(z.string()).default([]),
});

export const DatasetSchema = z.object({
  meta: DatasetMetaSchema,
  documents: z.array(DocumentSchema).default([]),
  parks: z.array(ParkSchema).default([]),
  employers: z.array(EmployerSchema).default([]),
  indicators: z.array(IndicatorSchema).default([]),
  contact: ContactSchema.nullable().optional(),
});

/**
 * Validate an assembled dataset. Returns plain-English error strings (not a raw
 * zod dump) so a non-engineer reading the scrape log can see what is wrong.
 */
export function validateDataset(obj) {
  const res = DatasetSchema.safeParse(obj);
  if (res.success) return { ok: true, data: res.data, errors: [] };
  const errors = res.error.issues.map(
    (i) => `${i.path.join(".") || "(root)"}: ${i.message}`,
  );
  return { ok: false, data: null, errors };
}
