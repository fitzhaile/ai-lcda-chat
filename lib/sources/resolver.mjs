// The source-priority resolver. For a metric, it tries each source in the
// catalog's priority order and returns the first authoritative value, recording
// every attempt (succeeded/failed and why) for transparency. If no source can
// answer, it returns ok:false rather than inventing a number.

import { METRICS } from "./metrics.mjs";
import { bea } from "./bea.mjs";
import { bls } from "./bls.mjs";
import { fred } from "./fred.mjs";

// (The legacy ./legacy/census.mjs adapter is intentionally NOT registered — METRICS
// routes nothing to it, and Census concepts are discovered via census-catalog.mjs.)
const ADAPTERS = { bea, bls, fred };

export function listMetrics() {
  return Object.keys(METRICS);
}

export function getAdapter(id) {
  return ADAPTERS[id];
}

/**
 * @returns {Promise<{ ok:boolean, metric:string, label?:string, category?:string,
 *   value?:number, unit?:string, source?:string, source_name?:string,
 *   source_url?:string, as_of?:string, note?:string,
 *   attempts:{source:string, ok:boolean, detail?:string}[] }>}
 */
export async function resolveMetric(metric, { log, geo } = {}) {
  const def = METRICS[metric];
  if (!def) return { ok: false, metric, error: `Unknown metric "${metric}"`, attempts: [] };

  const attempts = [];
  for (const sid of def.sources) {
    const adapter = ADAPTERS[sid];
    if (!adapter) {
      attempts.push({ source: sid, ok: false, detail: "no adapter registered" });
      continue;
    }
    try {
      const v = await adapter.fetchMetric(metric, { log, geo });
      if (v && v.value != null) {
        attempts.push({ source: sid, ok: true });
        return { ok: true, metric, label: def.label, category: def.category, ...v, attempts };
      }
      attempts.push({ source: sid, ok: false, detail: "no value" });
    } catch (e) {
      attempts.push({ source: sid, ok: false, detail: e.message });
      log?.warn(`${metric}: ${sid} threw (${e.message}); trying next source.`);
    }
  }
  return {
    ok: false,
    metric,
    label: def.label,
    attempts,
    note: "No source could provide this metric.",
  };
}
