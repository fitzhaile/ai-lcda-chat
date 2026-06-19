// Build curated LCDA property facts from the raw giswebtechguru "Properties" pull.
//
// Reads the raw ArcGIS FeatureServer response captured from LCDA's live GIS
// (system-of-record for property attributes), normalizes it, and emits
// data/dataset/gis-properties.json with full provenance. Re-runnable on the saved
// raw capture. Every normalization/suppression decision is logged in plain English
// so an operator can see exactly what was changed and why.
//
//   Raw source : data/dataset/sources/gis-properties-raw.json
//                 (where=TenantId=118 AND IsDeleted=0  — all statuses)
//   Contacts   : data/dataset/sources/gis-edo-users-raw.json
//   Output     : data/dataset/gis-properties.json
//
// Run: node scripts/build-gis-properties.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const SRC = "data/dataset/sources";
const rawPath = join(SRC, "gis-properties-raw.json");
const contactsPath = join(SRC, "gis-edo-users-raw.json");
const OUT = "data/dataset/gis-properties.json";
const log = (m) => console.log(m);

if (!existsSync(rawPath)) {
  console.error(`ERROR: missing ${rawPath}. Capture the GIS Properties response first (see header).`);
  process.exit(1);
}

const raw = JSON.parse(readFileSync(rawPath, "utf8"));
const feats = raw.features || [];
log(`Read ${feats.length} raw property records from ${rawPath}.`);

// --- helpers ----------------------------------------------------------------
const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
};
const bool = (v) => v === true || v === 1 || v === "true" || v === "1" || v === "True";
const clean = (v) => (v === null || v === undefined || v === "" || v === "null" ? null : v);

// Airport-distance outlier detection: one record in the GIS has a clearly wrong
// nearest-airport distance (a Midway 5-acre site listed far from any airport while
// its neighbors are ~30 mi). Rather than hardcode a property name, flag values that
// are implausibly large vs. the median, so the rule self-adjusts if the data changes.
const airportVals = feats.map((f) => num(f.attributes.AirportNearestDistance)).filter((v) => v != null).sort((a, b) => a - b);
const median = airportVals.length ? airportVals[Math.floor(airportVals.length / 2)] : null;
const threshold = median != null ? +(2.5 * median).toFixed(1) : null;
log(`Airport-distance median across ${airportVals.length} records = ${median} mi; suppression threshold = ${threshold} mi (values above are treated as data-entry errors).`);

// --- transform --------------------------------------------------------------
const records = feats.map((f) => {
  const a = f.attributes;
  const notes = [];

  let subtype = null;
  try { subtype = JSON.parse(a.PropertySubtype).Name; }
  catch { subtype = clean(a.PropertySubtype); if (a.PropertySubtype) notes.push(`Could not parse PropertySubtype JSON; kept raw "${a.PropertySubtype}".`); }

  const interMiles = num(a.InterstateNearestDistance);

  let airportMiles = num(a.AirportNearestDistance);
  if (airportMiles != null && threshold != null && airportMiles > threshold) {
    notes.push(`Suppressed nearest-airport distance ${airportMiles} mi — outlier above ${threshold} mi threshold (median ${median} mi); likely a data-entry error in the GIS. Field set to null.`);
    airportMiles = null;
  }

  const media = clean(a.PropertyMediaURLs);
  let mediaObj = null;
  try { mediaObj = media ? JSON.parse(media) : null; } catch { mediaObj = null; }
  // PropertyMediaURLs is a JSON value per record (a single object today). Count media items
  // from the PARSED JSON, not commas in the raw string; and read the real 360 flag
  // (IsThreeSixty) from INSIDE it — the top-level PropertyMediaHas360 is always 0.
  const mediaArr = Array.isArray(mediaObj) ? mediaObj : mediaObj && typeof mediaObj === "object" ? [mediaObj] : [];
  const has360 = mediaArr.some((m) => m && (m.IsThreeSixty === true || m.IsThreeSixty === 1 || m.IsThreeSixty === "true"));
  const rec = {
    name: a.PropertyName,
    status: a.PropertyStatus,
    type: clean(a.PropertyType),
    subtype,
    address: clean(a.PropertyAddress),
    city: clean(a.PropertyCity),
    county: clean(a.PropertyCounty),
    state: clean(a.PropertyState) || clean(a.PropretyState),
    zip: clean(a.PropertyZipCode),
    latitude: a.PropertyLatitude ?? null,
    longitude: a.PropertyLongitude ?? null,
    available_acres: num(a.PropertyAvailableAcres),
    acres_min: num(a.PropertyAcresMinAvailable),
    acres_max: num(a.PropertyAcresMaxAvailable),
    building_sqft: num(a.BuildingSqFtAvailable),
    building_sqft_min: num(a.BuildingSqFtMinimumAvailable),
    building_sqft_max: num(a.BuildingSqFtMaximumAvailable),
    for_sale: bool(a.PricingIsForSale),
    for_lease: bool(a.PricingIsForLease),
    sale_price: num(a.PricingSalePrice),
    lease_price: num(a.PricingLeasePrice),
    interstate_nearest_miles: interMiles,
    interstate_nearest_raw: clean(a.InterstateNearestDistance),
    airport_nearest_miles: airportMiles,
    airport_nearest_raw: clean(a.AirportNearestDistance),
    rail_access: bool(a.RailHasAccessAvailable),
    rail_carrier: clean(a.RailServiceCarrier),
    rail_active: bool(a.RailServiceIsActive),
    foreign_trade_zone: bool(a.ZoneForeignTradeZone),
    opportunity_zone: bool(a.ZoneIsInsideFedOppZone),
    tif_area: bool(a.ZoneIncentiveTaxIncrementFinancingArea),
    enterprise_zone: bool(a.ZoneEnterpriseZone),
    zoning_site: clean(a.ZoningSite),
    zoning_building: clean(a.ZoningBuilding),
    certified_site: bool(a.SiteCertifiedProperty),
    competitive_site: bool(a.SiteIsCompetitiveSite),
    shovel_ready: bool(a.SiteShovelReady),
    ownership: clean(a.SiteOwnership),
    media_count: mediaArr.length,
    has_360: has360,
    data_quality_notes: notes,
  };
  if (notes.length) log(`  ${rec.name}: ${notes.join(" ")}`);
  return rec;
});

// --- contacts ---------------------------------------------------------------
let contacts = [];
if (existsSync(contactsPath)) {
  const c = JSON.parse(readFileSync(contactsPath, "utf8"));
  contacts = (c.response || []).map((u) => ({
    name: [u.Name, u.LastName].filter(Boolean).join(" ").trim(),
    title: clean(u.Designation),
    email: clean(u.EmailAddress),
    phone: clean(u.PhoneNumber),
    mobile: clean(u.MobileNumber),
  }));
  log(`Read ${contacts.length} EDO contacts from ${contactsPath}.`);
}

// --- emit -------------------------------------------------------------------
const statuses = records.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {});
const out = {
  gis_meta: {
    source: "LCDA GIS (giswebtechguru) — Properties FeatureServer, TenantId 118",
    endpoint: "https://koopsrv.giswebtechguru.com/marklogic/Properties/FeatureServer/0/query",
    query: "where=TenantId=118 AND IsDeleted=0 (all statuses: Active + Inactive)",
    retrieved: new Date().toISOString().slice(0, 10),
    system_of_record:
      "LCDA's live GIS is the system-of-record for property attributes. Figures are LCDA-published (sourced=false, not independently verified). On conflict with marketing infographics, the GIS wins.",
    record_count: records.length,
    statuses,
    normalization:
      "Distances parsed to miles (raw kept alongside); PropertySubtype JSON parsed to its Name; nearest-airport outliers suppressed (see each record's data_quality_notes).",
  },
  sites_and_buildings: records,
  lcda_contacts: contacts,
};
writeFileSync(OUT, JSON.stringify(out, null, 2));
log(`\nWrote ${OUT}`);
log(`  ${records.length} properties ${JSON.stringify(statuses)}, ${contacts.length} contacts.`);
log(`  Suppressed/flagged records: ${records.filter((r) => r.data_quality_notes.length).map((r) => r.name).join(", ") || "none"}.`);
