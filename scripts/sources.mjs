// CLI for the external source-priority layer.
//
//   node --env-file=.env scripts/sources.mjs                  # resolve all metrics
//   node --env-file=.env scripts/sources.mjs gdp population   # specific metrics
//   node --env-file=.env scripts/sources.mjs --compare        # + compare to internal LCDA dataset
//
// (npm run sources  /  npm run sources:compare)

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createLogger } from "../scraper/lib/log.mjs";
import { resolveMetric, listMetrics, INTERNAL_TO_METRIC } from "../lib/sources/index.mjs";

const log = createLogger();
const args = process.argv.slice(2);
const compare = args.includes("--compare");
const requested = args.filter((a) => !a.startsWith("--"));
const metrics = requested.length ? requested : listMetrics();

const fmt = (v, unit) =>
  unit === "$"
    ? "$" + Math.round(v).toLocaleString("en-US")
    : unit === "%"
      ? `${v}%`
      : Number(v).toLocaleString("en-US");

// Load the internal dataset for comparison (only if --compare).
let internal = new Map();
if (compare) {
  const p = join(process.env.DATA_DIR || "./data", "dataset", "dataset.json");
  if (existsSync(p)) {
    const d = JSON.parse(readFileSync(p, "utf8"));
    internal = new Map(d.indicators.map((i) => [i.key, i]));
  } else {
    log.warn(`No dataset at ${p}; --compare will be skipped.`);
  }
}
const metricToInternal = Object.fromEntries(
  Object.entries(INTERNAL_TO_METRIC).map(([internalKey, metric]) => [metric, internalKey]),
);

log.info(`Resolving ${metrics.length} metric(s) from authoritative sources${compare ? ", comparing to the internal LCDA dataset" : ""}.`);
log.blank();

let resolved = 0;
for (const m of metrics) {
  const res = await resolveMetric(m, { log });
  if (res.ok) {
    resolved++;
    log.ok(`${res.label}: ${fmt(res.value, res.unit)}  —  ${res.source_name} (as of ${res.as_of})`);
    if (compare) {
      const ind = internal.get(metricToInternal[m]);
      if (ind && ind.measure.value != null) {
        const pct = ((ind.measure.value - res.value) / res.value) * 100;
        const dir = Math.abs(pct) < 3 ? "matches" : pct < 0 ? "LOW" : "HIGH";
        log.info(`     LCDA (uncited): ${fmt(ind.measure.value, res.unit)} → ${Math.abs(pct).toFixed(1)}% ${dir} vs ${res.source}`);
      }
    }
  } else {
    const tried = res.attempts.map((a) => `${a.source}${a.ok ? "✓" : "✗"}`).join(", ") || "none";
    log.warn(`${res.label || m}: UNAVAILABLE (tried: ${tried}). ${res.note || res.error || ""}`);
  }
}

log.blank();
log.info(`Resolved ${resolved}/${metrics.length} metrics from authoritative sources.`);
