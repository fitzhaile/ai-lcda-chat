// Authoritative "nearby counties" via the Census County Adjacency File — the
// counties that actually share a border. This replaces guessing the set from the
// model's (or anyone's) geographic memory: e.g. Chatham IS adjacent to Liberty,
// which is easy to get wrong from recollection.
//
// 2010 vintage: county borders are essentially static (Connecticut's 2022 planning
// regions are the only notable change and are irrelevant to Georgia). The file is
// tab-separated `"County" GEOID "Neighbor" GEOID`, with blank leading cells
// continuing the current county's neighbor list.

import { fetchText } from "../../scraper/lib/http.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

const ADJ_URL = "https://www2.census.gov/geo/docs/reference/county_adjacency.txt";
const CACHE = join(process.env.DATA_DIR || "./data", "cache", "county-adjacency.json");

let _adj = null; // { [geoid]: [{ name, fips }] } — neighbors, self excluded

// '"Bryan County, GA"' -> 'Bryan County' (drops the state suffix so resolveCounty matches)
const bareName = (quoted) => String(quoted).replace(/^"|"$/g, "").split(",")[0].trim();

export async function loadAdjacency({ log } = {}) {
  if (_adj) return _adj;
  if (existsSync(CACHE)) { try { _adj = JSON.parse(readFileSync(CACHE, "utf8")); return _adj; } catch {} }
  const r = await fetchText(ADJ_URL, { log, retries: 2, timeoutMs: 60000 });
  if (!r.ok) { log?.warn(`geography: could not fetch the County Adjacency File (${r.error || "HTTP " + r.status}).`); return {}; }
  const map = {};
  let cur = null;
  for (const line of r.text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const f = line.split("\t");
    if (f.length < 4) continue;
    const countyGeoid = f[1].trim();
    const neighGeoid = f[3].trim();
    if (countyGeoid) cur = countyGeoid;
    if (!cur || !neighGeoid || neighGeoid === cur) continue; // skip self
    (map[cur] ||= []).push({ name: bareName(f[2]), fips: neighGeoid });
  }
  _adj = map;
  try { mkdirSync(dirname(CACHE), { recursive: true }); writeFileSync(CACHE, JSON.stringify(map)); log?.info(`geography: cached adjacency for ${Object.keys(map).length} counties.`); } catch {}
  return _adj;
}

// Counties bordering `geo`, as [{ name, fips }] (self excluded).
export async function adjacentCounties(geo, { log } = {}) {
  const adj = await loadAdjacency({ log });
  return adj[geo.fips] || [];
}
