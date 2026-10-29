// Catalog-driven BEA Regional access via BEA's OWN parameter-discovery API — no
// hardcoded table/line list. We fetch the Regional table catalog (GetParameterValues
// TableName) and a table's line codes (GetParameterValuesFiltered LineCode), cache
// them, and search by description. Fetch returns a county time series with the
// reported unit applied (thousands/millions → absolute). Covers county GDP
// (CAGDP2), personal income & components (CAINC*), employment (CAEMP*), etc.

import { fetchText } from "../../scraper/lib/http.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

const DATA_DIR = process.env.DATA_DIR || "./data";
const TABLES_PATH = join(DATA_DIR, "cache", "bea-regional-tables.json");
const LINES_DIR = join(DATA_DIR, "cache", "bea-lines");

const num = (s) => { const n = Number(String(s ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : null; };

async function beaJson(params, { log } = {}) {
  const key = process.env.BEA_API_KEY;
  if (!key) { log?.warn("bea: BEA_API_KEY not set."); return null; }
  const url = `https://apps.bea.gov/api/data?&UserID=${key}&ResultFormat=json&${params}`;
  const r = await fetchText(url, { log, retries: 2, timeoutMs: 25000 });
  if (!r.ok) return null;
  try { return JSON.parse(r.text); } catch { return null; }
}

let _tables = null;
export async function loadBeaTables({ log } = {}) {
  if (_tables) return _tables;
  if (existsSync(TABLES_PATH)) { try { _tables = JSON.parse(readFileSync(TABLES_PATH, "utf8")); return _tables; } catch {} }
  const j = await beaJson("method=GetParameterValues&datasetname=Regional&ParameterName=TableName", { log });
  const vals = j?.BEAAPI?.Results?.ParamValue || [];
  _tables = vals.map((v) => ({ table: v.Key, desc: v.Desc })).filter((t) => t.table);
  try { mkdirSync(dirname(TABLES_PATH), { recursive: true }); writeFileSync(TABLES_PATH, JSON.stringify(_tables)); log?.info(`bea: cached ${_tables.length} Regional tables.`); } catch {}
  return _tables;
}

const _lines = new Map();
export async function loadBeaLines(table, { log } = {}) {
  if (_lines.has(table)) return _lines.get(table);
  const p = join(LINES_DIR, `${table}.json`);
  if (existsSync(p)) { try { const v = JSON.parse(readFileSync(p, "utf8")); _lines.set(table, v); return v; } catch {} }
  const j = await beaJson(`method=GetParameterValuesFiltered&datasetname=Regional&TargetParameter=LineCode&TableName=${table}`, { log });
  const vals = j?.BEAAPI?.Results?.ParamValue || [];
  const lines = vals.map((v) => ({ linecode: String(v.Key), desc: String(v.Desc || "").replace(/^\[[^\]]*\]\s*/, "") }));
  _lines.set(table, lines);
  try { mkdirSync(LINES_DIR, { recursive: true }); writeFileSync(p, JSON.stringify(lines)); } catch {}
  return lines;
}

const tok = (s) => String(s).toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);

// Search county (CA*) Regional tables + their line codes for a concept.
export async function searchBea(query, { limit = 8, log } = {}) {
  const tables = (await loadBeaTables({ log })).filter((t) => /^CA/.test(t.table));
  const q = tok(query);
  if (!q.length) return [];
  const rankedTables = tables
    .map((t) => { const h = new Set(tok(t.desc)); return { ...t, hits: q.filter((x) => h.has(x)).length }; })
    .filter((t) => t.hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 4);
  const qPhrase = q.join(" ");
  const candidates = [];
  for (const t of rankedTables) {
    for (const ln of await loadBeaLines(t.table, { log })) {
      const h = new Set(tok(`${t.desc} ${ln.desc}`));
      const hits = q.filter((x) => h.has(x)).length;
      const phrase = tok(ln.desc).join(" ").includes(qPhrase) ? 3 : 0;
      if (hits || phrase) candidates.push({ table: t.table, table_desc: t.desc, linecode: ln.linecode, line_desc: ln.desc, score: hits + phrase });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit).map(({ score, ...c }) => c);
}

// Fetch a (table, linecode) for a county across years → time series with unit applied.
export async function fetchBeaSeries(table, linecode, geo, { startYear = 2017, endYear = 2023, log } = {}) {
  const years = [];
  for (let y = startYear; y <= endYear; y++) years.push(y);
  const j = await beaJson(`method=GetData&datasetname=Regional&TableName=${table}&LineCode=${linecode}&GeoFips=${geo.beaGeoFips}&Year=${years.join(",")}`, { log });
  const results = j?.BEAAPI?.Results;
  const err = j?.BEAAPI?.Error || results?.Error;
  if (err) { log?.warn(`bea: ${table}/${linecode} — ${err?.APIErrorDescription || JSON.stringify(err)}`); return { ok: false, reason: "BEA API error." }; }
  const data = Array.isArray(results) ? results[0]?.Data : results?.Data;
  if (!Array.isArray(data) || !data.length) return { ok: false, reason: `BEA returned no data for ${table}/${linecode} in ${geo.name}.` };

  let unit = "$";
  let unitSet = false;
  const points = [];
  for (const d of data) {
    const v = num(d.DataValue);
    if (v == null) continue;
    const u = String(d.CL_UNIT || "").toLowerCase();
    const mult = u.includes("thousand") ? 1e3 : u.includes("million") ? 1e6 : 1;
    const rowUnit = /dollar/.test(u) ? "$" : /person|number/.test(u) ? "" : /percent/.test(u) ? "%" : unit;
    // Set the series unit ONCE (from the first row), not last-row-wins — and warn if a
    // later vintage reports a different unit rather than silently relabeling the whole series.
    if (!unitSet) { unit = rowUnit; unitSet = true; }
    else if (rowUnit !== unit) log?.warn(`bea: ${table}/${linecode} mixes units across years (${unit} vs ${rowUnit}); keeping the series labeled ${unit}.`);
    points.push({ year: Number(d.TimePeriod), value: mult === 1 ? v : Math.round(v * mult) });
  }
  points.sort((a, b) => a.year - b.year);
  return { ok: true, table, linecode, geo, unit, points };
}
