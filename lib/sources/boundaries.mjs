// Authoritative area boundaries for choropleth maps, from the US Census Bureau's
// TIGERweb ArcGIS REST services (keyless). Supports counties (GEOID = state+county
// FIPS, e.g. "13179") and ZCTAs (GEOID = the 5-digit code, e.g. "31313").
//
// The layer id inside each TIGERweb service is DISCOVERED from the service's own
// layer list (names like "Counties" / "ZIP Code Tabulation Areas") rather than
// hardcoded, and every boundary is cached on disk so each area is fetched from
// Census at most once. Geometry is requested as GeoJSON; if the server answers in
// Esri JSON instead, rings are converted. Never guesses: no boundary → a clear
// reason the caller can show.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fetchText } from "../../scraper/lib/http.mjs";

const DATA_DIR = process.env.DATA_DIR || "./data";
const cachePath = (type, geoid) => join(DATA_DIR, "cache", "boundaries", `${type}-${geoid}.json`);

const SERVICES = {
  county: {
    url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer",
    layerMatch: /^counties$/i,
    where: (geoid) => `GEOID='${geoid}'`,
  },
  zcta: {
    url: "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer",
    layerMatch: /zip code tabulation/i,
    where: (geoid) => `GEOID='${geoid}'`,
  },
};

const _layerIds = new Map(); // service url -> layer id (per process)

// Find the layer id whose name matches (e.g. "Counties") by asking the service
// for its own layer list — robust to TIGERweb reshuffling layer numbers.
async function layerIdFor(svc, { log } = {}) {
  if (_layerIds.has(svc.url)) return _layerIds.get(svc.url);
  const r = await fetchText(`${svc.url}?f=json`, { log, retries: 2, timeoutMs: 20000 });
  if (!r.ok) return { error: `TIGERweb service list unreachable (${r.error || "HTTP " + r.status}).` };
  let layers;
  try { layers = JSON.parse(r.text).layers || []; } catch { return { error: "TIGERweb service list was not JSON." }; }
  const hit = layers.find((l) => svc.layerMatch.test(l.name || ""));
  if (!hit) return { error: `TIGERweb service has no layer matching ${svc.layerMatch} (layers: ${layers.map((l) => l.name).join(", ")}).` };
  log?.info(`boundaries: TIGERweb layer "${hit.name}" (id ${hit.id}) for ${svc.url.split("/TIGERweb/")[1]}.`);
  _layerIds.set(svc.url, hit.id);
  return hit.id;
}

// Esri shoelace: sum > 0 ⇒ clockwise (Esri's outer-ring winding); holes are counter-clockwise.
function ringIsClockwise(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
  return sum > 0;
}

// Esri JSON polygon rings → GeoJSON geometry. Esri encodes OUTER rings clockwise and holes
// counter-clockwise, with multiple outer rings for multi-part geometries (e.g. a coastal
// county plus its barrier islands). Group each outer ring with the holes that follow it so
// islands render as separate polygons, not as holes punched in the mainland.
export function esriRingsToGeoJson(geom) {
  if (!geom?.rings?.length) return null;
  const polygons = [];
  for (const ring of geom.rings) {
    if (ringIsClockwise(ring) || !polygons.length) polygons.push([ring]); // outer ring (or a leading hole, defensively)
    else polygons[polygons.length - 1].push(ring); // hole of the current polygon
  }
  return polygons.length === 1 ? { type: "Polygon", coordinates: polygons[0] } : { type: "MultiPolygon", coordinates: polygons };
}

/**
 * Get one area's boundary as a GeoJSON geometry.
 * @param {{type: "county"|"zcta", geoid: string}} a
 * @returns {Promise<{ok: true, geometry: object, name?: string} | {ok: false, reason: string}>}
 */
export async function getBoundary({ type, geoid }, { log } = {}) {
  const svc = SERVICES[type];
  if (!svc) return { ok: false, reason: `Unknown area type "${type}" — boundaries exist for county and zcta.` };

  const p = cachePath(type, geoid);
  if (existsSync(p)) {
    try {
      const cached = JSON.parse(readFileSync(p, "utf8"));
      log?.info(`boundaries: ${type} ${geoid} from disk cache.`);
      return { ok: true, ...cached };
    } catch { /* corrupt cache — refetch */ }
  }

  const layerId = await layerIdFor(svc, { log });
  if (layerId?.error) return { ok: false, reason: layerId.error };

  // geometryPrecision=5 ≈ 1 m; maxAllowableOffset thins dense TIGER vertices so a
  // county outline is a few hundred points, not tens of thousands.
  const q =
    `${svc.url}/${layerId}/query?where=${encodeURIComponent(svc.where(geoid))}` +
    `&outFields=GEOID,NAME&returnGeometry=true&outSR=4326&geometryPrecision=5&maxAllowableOffset=0.0005&f=geojson`;
  const r = await fetchText(q, { log, retries: 2, timeoutMs: 30000 });
  if (!r.ok) return { ok: false, reason: `TIGERweb boundary query failed for ${type} ${geoid} (${r.error || "HTTP " + r.status}).` };

  let geometry = null, name;
  try {
    const j = JSON.parse(r.text);
    if (j.features?.length) {
      // GeoJSON answer
      geometry = j.features[0].geometry || null;
      name = j.features[0].properties?.NAME;
    } else if (j.error) {
      return { ok: false, reason: `TIGERweb rejected the query for ${type} ${geoid}: ${j.error.message || JSON.stringify(j.error)}.` };
    }
  } catch {
    return { ok: false, reason: `TIGERweb returned non-JSON for ${type} ${geoid}.` };
  }
  if (!geometry) {
    // Some ArcGIS versions ignore f=geojson — retry as Esri JSON and convert rings.
    const r2 = await fetchText(q.replace("f=geojson", "f=json"), { log, retries: 1, timeoutMs: 30000 });
    if (r2.ok) {
      try {
        const j2 = JSON.parse(r2.text);
        const f = j2.features?.[0];
        geometry = esriRingsToGeoJson(f?.geometry);
        name = f?.attributes?.NAME;
      } catch { /* handled below */ }
    }
  }
  if (!geometry) return { ok: false, reason: `No boundary found for ${type} ${geoid} — the GEOID may not exist in TIGERweb.` };

  const out = { geometry, name };
  try {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(out));
  } catch (e) {
    log?.warn(`boundaries: fetched ${type} ${geoid} but could not cache it (${e.message}); will refetch next time.`);
  }
  log?.ok ? log.ok(`boundaries: fetched ${type} ${geoid} (“${name || "?"}”) from TIGERweb and cached it.`) : log?.info?.(`boundaries: fetched ${type} ${geoid} from TIGERweb.`);
  return { ok: true, ...out };
}
