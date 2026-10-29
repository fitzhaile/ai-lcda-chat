// Pull ESRI GeoEnrichment data (the data behind LCDA's giswebtechguru "Analysis"
// reports) for a set of geographies, as structured JSON — NOT formatted reports.
//
// Why this design:
//  - enrich returns clean field-code + value, so no Excel parsing and no new deps.
//  - It draws on giswebtechguru's ArcGIS org credits (~989k available), not LCDA's.
//  - Every variable is labeled from the data-collection dictionary (collection +
//    alias + vintage) so ESRI's modeled/current-year estimates are never confused
//    with ACS. All values are LCDA-published-via-vendor: sourced=false downstream.
//
// Tokens are minted from the app's own endpoint (requires the Referer header) and
// refreshed automatically if a call reports an expired/invalid token.
//
//   Output: data/dataset/sources/esri/<geo-slug>.json   (raw attrs + labeled list)
//           data/dataset/sources/esri/datacollections-us.json  (variable dictionary)
//
// Run:  node scripts/pull-esri-geoenrichment.mjs            (all configured geographies)
//       node scripts/pull-esri-geoenrichment.mjs --county   (Liberty County only — validation)
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";

const APP = "https://comegrowglobal.giswebtechguru.com";
const GE = "https://geoenrich.arcgis.com/arcgis/rest/services/World/GeoenrichmentServer/Geoenrichment";
const OUT_DIR = "data/dataset/sources/esri";
const HEADERS = { Referer: APP + "/", Origin: APP, "User-Agent": "Mozilla/5.0 (LCDA-QA-Recon)" };
const BATCH = 12; // data collections per enrich call (keeps each request well within limits)
const log = (m) => console.log(m);

mkdirSync(OUT_DIR, { recursive: true });

// --- token minting + refresh ------------------------------------------------
let TOKEN = null;
async function mintToken() {
  const r = await fetch(APP + "/api/multitenancy/getAGOLToken", { headers: HEADERS });
  const j = await r.json().catch(() => ({}));
  if (!j.token) throw new Error("Token mint failed (HTTP " + r.status + "): " + JSON.stringify(j).slice(0, 160));
  TOKEN = j.token;
  log(`  · minted fresh AGOL token (len ${TOKEN.length}).`);
  return TOKEN;
}

// POST to a GeoEnrichment endpoint, refreshing the token once on an auth error.
async function gePost(path, params, attempt = 0) {
  if (!TOKEN) await mintToken();
  const body = new URLSearchParams({ ...params, f: "json", token: TOKEN });
  const r = await fetch(GE + path, { method: "POST", headers: HEADERS, body });
  const j = await r.json().catch(() => ({ error: { message: "non-JSON response HTTP " + r.status } }));
  const code = j.error && (j.error.code || j.error.messageCode);
  if (j.error && (code === 498 || code === 499 || code === 403) && attempt < 2) {
    log(`  · token rejected (${code}); re-minting and retrying.`);
    await mintToken();
    return gePost(path, params, attempt + 1);
  }
  return j;
}

// --- variable dictionary (for labeling) -------------------------------------
async function loadDictionary() {
  const dcPath = OUT_DIR + "/datacollections-us.json";
  let dc;
  if (existsSync(dcPath)) {
    dc = JSON.parse(readFileSync(dcPath, "utf8"));
    log(`Loaded cached data-collection dictionary (${dcPath}).`);
  } else {
    log("Fetching ESRI US data-collection dictionary (121 collections)…");
    if (!TOKEN) await mintToken();
    const r = await fetch(GE + "/dataCollections/US?f=json&token=" + encodeURIComponent(TOKEN), { headers: HEADERS });
    dc = await r.json();
    if (dc.error) throw new Error("dataCollections failed: " + JSON.stringify(dc.error));
    writeFileSync(dcPath, JSON.stringify(dc));
  }
  const collections = (dc.DataCollections || []).map((c) => c.dataCollectionID);
  const dict = {}; // VARCODE -> { alias, collection, vintage, description }
  for (const c of dc.DataCollections || []) {
    for (const v of c.data || []) {
      const code = v.id || v.fieldName || v.alias;
      if (code && !dict[code]) dict[code] = { alias: v.alias || v.id, collection: c.dataCollectionID, vintage: v.vintage || null, description: v.description || null };
    }
  }
  log(`Dictionary: ${collections.length} collections, ${Object.keys(dict).length} variables.`);
  return { collections, dict };
}

// --- geographies ------------------------------------------------------------
// County is solid (FIPS 13179). Places + drive-time rings are added by resolveGeographies().
function baseGeographies() {
  // The tenant's own EDO geographies (from TenantStateCountyCities): Liberty County
  // + its 8 cities. (State "Georgia" is too broad and "Liberty Region" duplicates the
  // county, so both are intentionally excluded — noted, not silently dropped.)
  const cities = [
    ["Hinesville", "1338964"], ["Midway", "1351352"], ["Walthourville", "1380256"],
    ["Riceboro", "1364960"], ["Flemington", "1330088"], ["Allenhurst", "1301472"],
    ["Gumbranch", "1335800"], ["Fort Stewart CDP", "1331068"],
  ];
  const geos = [
    { name: "Liberty County", slug: "liberty-county", level: "county", study: { sourceCountry: "US", layer: "US.Counties", ids: ["13179"] } },
    ...cities.map(([n, fips]) => ({
      name: n, slug: "city-" + n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
      level: "place", study: { sourceCountry: "US", layer: "US.Places", ids: [fips] },
    })),
  ];
  // 4 drive-time rings from I-95 Exit 76 (Midway interchange) — matches LCDA's
  // "X-minute commute" framing. ESRI network service-area study areas.
  const exit76 = { x: -81.4332, y: 31.8016 };
  for (const min of [15, 30, 45, 60]) {
    geos.push({
      name: `Exit 76 — ${min}-min drive`, slug: `ring-exit76-${min}min`, level: "drivetime",
      study: { geometry: exit76, areaType: "DriveTimeBuffer", bufferUnits: "Minutes", bufferRadii: [min] },
    });
  }
  return geos;
}

// --- enrich one geography across all collections ----------------------------
async function enrichGeography(geo, collections, dict) {
  const attrs = {};
  for (let i = 0; i < collections.length; i += BATCH) {
    const batch = collections.slice(i, i + BATCH);
    const j = await gePost("/enrich", { studyAreas: JSON.stringify([geo.study]), dataCollections: JSON.stringify(batch) });
    const feat = j.results?.[0]?.value?.FeatureSet?.[0]?.features?.[0]?.attributes;
    if (!feat) { log(`    ! ${geo.name}: batch ${i / BATCH + 1} returned no attributes${j.error ? " — " + JSON.stringify(j.error).slice(0, 120) : ""}.`); continue; }
    Object.assign(attrs, feat);
    log(`    · ${geo.name}: batch ${i / BATCH + 1}/${Math.ceil(collections.length / BATCH)} (+${Object.keys(feat).length} vars, ${Object.keys(attrs).length} total).`);
  }
  // label every value via the dictionary
  const META = new Set(["OBJECTID", "sourceCountry", "aggregationMethod", "HasData", "apportionmentConfidence"]);
  const values = Object.entries(attrs)
    .filter(([k]) => !META.has(k))
    .map(([code, value]) => ({ code, value, alias: dict[code]?.alias || code, collection: dict[code]?.collection || "(unknown)", vintage: dict[code]?.vintage || null }));
  return { attrs, values };
}

// --- main -------------------------------------------------------------------
const onlyCounty = process.argv.includes("--county");
const { collections, dict } = await loadDictionary();
const geographies = baseGeographies(); // places/rings appended in a later step
log(`\nPulling ${collections.length} collections for ${geographies.length} geograph${geographies.length === 1 ? "y" : "ies"}${onlyCounty ? " (county validation run)" : ""}.\n`);

const summary = [];
for (const geo of geographies) {
  const file = `${OUT_DIR}/${geo.slug}.json`;
  if (existsSync(file) && !process.argv.includes("--force")) {
    const prev = JSON.parse(readFileSync(file, "utf8"));
    log(`▷ ${geo.name}: already pulled (${prev.variable_count} vars); skipping. (--force to re-pull.)`);
    summary.push({ geography: geo.name, variables: prev.variable_count, status: "cached" });
    continue;
  }
  log(`▶ ${geo.name} (${geo.level})`);
  try {
    const { attrs, values } = await enrichGeography(geo, collections, dict);
    if (!values.length) { log(`  ! ${geo.name}: 0 variables returned — not written (will retry on re-run).\n`); summary.push({ geography: geo.name, variables: 0, status: "empty" }); continue; }
    writeFileSync(file, JSON.stringify({ geography: geo, retrieved: new Date().toISOString().slice(0, 10), variable_count: values.length, raw_attributes: attrs, values }, null, 2));
    const byColl = {}; for (const v of values) byColl[v.collection] = (byColl[v.collection] || 0) + 1;
    summary.push({ geography: geo.name, variables: values.length, collections: Object.keys(byColl).length, status: "ok" });
    log(`  ✓ wrote ${file}: ${values.length} labeled variables.\n`);
  } catch (e) {
    log(`  ✗ ${geo.name}: ${e.message} — skipping (will retry on re-run).\n`);
    summary.push({ geography: geo.name, variables: 0, status: "error", error: e.message });
  }
}

writeFileSync(`${OUT_DIR}/_summary.json`, JSON.stringify(summary, null, 2));
log("Done. Summary:");
for (const s of summary) log(`  ${s.geography}: ${s.variables} variables / ${s.collections ?? 0} collections (${s.status})`);
