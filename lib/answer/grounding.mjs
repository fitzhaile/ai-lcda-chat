// Retrieval: build the GROUNDING SET — the only values an answer may use.
//
// Applies the source-of-record policy: for economic indicators the authoritative
// value comes from the external resolver (Census/BEA/BLS/FRED), with the LCDA's
// (often stale) figure attached as `internal_value` for transparency. For
// LCDA-specific facts (parks, employers, cost-of-living indices) the internal
// dataset is authoritative.

import { resolveMetric } from "../sources/resolver.mjs";
import { INTERNAL_TO_METRIC } from "../sources/metrics.mjs";

const METRIC_TO_INTERNAL = Object.fromEntries(
  Object.entries(INTERNAL_TO_METRIC).map(([internalKey, metric]) => [metric, internalKey]),
);

export async function buildGrounding(
  { metrics = [], internalKeys = [], parks = false, employers = false, dataset = null } = {},
  { log } = {},
) {
  const data = [];
  let n = 0;
  const nextId = () => `g${++n}`;

  // 1) External metrics (authoritative for indicators).
  for (const metric of metrics) {
    const res = await resolveMetric(metric, { log });
    const internalInd = dataset?.indicators?.find((i) => i.key === METRIC_TO_INTERNAL[metric]);
    const internalVal = internalInd?.measure?.value ?? null;

    if (res.ok) {
      data.push({
        id: nextId(),
        label: res.label,
        value: res.value,
        unit: res.unit,
        source: res.source,
        source_name: res.source_name,
        source_url: res.source_url,
        as_of: res.as_of,
        sourced: true,
        internal_value: internalVal,
        note:
          internalVal != null && res.value != null
            ? `LCDA's website self-reports ${internalInd.measure.raw} (not cross-checked against an external agency); the authoritative figure is used here.`
            : undefined,
      });
    } else {
      // Unavailable — keep a null datum so the answer can say so, never invent. Carry the
      // LCDA internal_value (still value:null) so the transparency figure isn't discarded
      // exactly when the authoritative source is missing.
      data.push({
        id: nextId(),
        label: res.label || metric,
        value: null,
        source: "unavailable",
        source_name: "No authoritative source available",
        internal_value: internalVal,
        note: `Sources tried: ${res.attempts.map((a) => a.source).join(", ") || "none"}.${internalVal != null ? ` LCDA's website self-reports ${internalInd.measure.raw} — shown for transparency, not as a verified value.` : ""}`,
      });
    }
  }

  // 2) Internal indicators with no agency equivalent (e.g. cost-of-living indices).
  for (const key of internalKeys) {
    const ind = dataset?.indicators?.find((i) => i.key === key);
    if (!ind) continue;
    data.push({
      id: nextId(),
      label: ind.label,
      value: ind.measure.value,
      unit: ind.measure.unit,
      source: "lcda-internal",
      source_name: "LCDA website (comegrow.global)",
      source_url: ind.provenance?.source_url,
      as_of: ind.provenance?.as_of,
      sourced: ind.provenance?.sourced ?? false,
      note: ind.provenance?.sourced === false ? "Self-reported by LCDA." : undefined,
    });
  }

  // 3) Parks (LCDA-specific; internal is authoritative).
  if (parks && dataset?.parks) {
    for (const p of dataset.parks) {
      const src = { source: "lcda-internal", source_name: "LCDA website (comegrow.global)", source_url: p.url || p.provenance?.source_url, sourced: false };
      if (p.acreage_total?.value != null) data.push({ id: nextId(), label: `${p.name} — total acreage`, value: p.acreage_total.value, unit: "acres", ...src });
      if (p.acreage_available?.value != null) data.push({ id: nextId(), label: `${p.name} — available acreage`, value: p.acreage_available.value, unit: "acres", ...src });
    }
  }

  // 4) Employers (LCDA-specific).
  if (employers && dataset?.employers) {
    for (const e of dataset.employers) {
      if (e.employees?.value != null) {
        data.push({
          id: nextId(),
          label: `${e.name} — employees`,
          value: e.employees.value,
          unit: "employees",
          source: "lcda-internal",
          source_name: "LCDA website (comegrow.global)",
          source_url: e.provenance?.source_url,
          sourced: false,
        });
      }
    }
  }

  return data;
}
