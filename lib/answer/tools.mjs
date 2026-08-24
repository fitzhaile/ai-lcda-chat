// The tools Claude may call to GATHER data. This is the only way numbers enter an
// answer: an executor fetches an authoritative value (external agency or the
// internal LCDA dataset), records it as a GROUNDING datum, and hands Claude back a
// compact result that includes the grounding_id to cite. Claude never supplies a
// number itself — if it isn't in a tool result, it isn't in the answer.
//
// Each executor receives ctx = { ground, dataset, log } where ground(datum) assigns
// the datum a grounding id, stores it, and returns that id.

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { resolveCounty } from "../sources/geo.mjs";
import { resolveMetric } from "../sources/resolver.mjs";
import { METRICS } from "../sources/metrics.mjs";
import { searchCensusVariables, fetchCensusVariables, fetchCensusSeries, datasetLabel, resolveAcsYear } from "../sources/census-catalog.mjs";
import { fetchQcewSectors, fetchQcewSectorSeries } from "../sources/qcew.mjs";
import { fetchLausSeries } from "../sources/bls.mjs";
import { searchBea, fetchBeaSeries, loadBeaLines } from "../sources/bea-catalog.mjs";
import { adjacentCounties } from "../sources/geography.mjs";
import { fetchFmr } from "../sources/hud.mjs";
import { fetchElectricityPrice } from "../sources/eia.mjs";

// Deep-merge operator corrections over the assembled dataset: nested objects merge
// key-by-key; arrays and scalars REPLACE (an override array replaces the whole list).
function deepMerge(target, src) {
  for (const k of Object.keys(src)) {
    const a = target[k], b = src[k];
    if (b && typeof b === "object" && !Array.isArray(b) && a && typeof a === "object" && !Array.isArray(a)) deepMerge(a, b);
    else target[k] = b;
  }
  return target;
}

export function loadDataset() {
  const dir = join(process.env.DATA_DIR || "./data", "dataset");
  const p = join(dir, "dataset.json");
  if (!existsSync(p)) return null;
  const ds = JSON.parse(readFileSync(p, "utf8"));
  // Merge vision-extracted infographic facts (kept in a separate file so a
  // re-scrape doesn't overwrite them): incentives, workforce, logistics.
  const igPath = join(dir, "infographic-facts.json");
  if (existsSync(igPath)) {
    try {
      const ig = JSON.parse(readFileSync(igPath, "utf8"));
      for (const k of Object.keys(ig)) if (k !== "meta") ds[k] = ig[k];
    } catch {
      /* ignore a malformed infographic file */
    }
  }
  // Merge LCDA GIS property facts (giswebtechguru "Properties" layer) — kept in a
  // separate file so a re-scrape of the marketing site never overwrites the
  // authoritative GIS data. Keys: gis_meta, sites_and_buildings, lcda_contacts.
  const gisPath = join(dir, "gis-properties.json");
  if (existsSync(gisPath)) {
    try {
      const gp = JSON.parse(readFileSync(gisPath, "utf8"));
      for (const k of Object.keys(gp)) ds[k] = gp[k];
    } catch {
      /* ignore a malformed gis file */
    }
  }
  // Merge curated ESRI GeoEnrichment area data (current-year estimates, tiered &
  // labeled; full raw kept in sources/esri/ as provenance).
  const esriPath = join(dir, "esri-area-data.json");
  if (existsSync(esriPath)) {
    try {
      ds.esri_area_data = JSON.parse(readFileSync(esriPath, "utf8"));
    } catch {
      /* ignore a malformed esri file */
    }
  }
  // MANUAL-OVERRIDES-PRESERVED guardrail, applied LAST so operator corrections win over
  // EVERY merged source — dataset.json AND the GIS / infographic / ESRI side files (which
  // a scrape-time apply never reached). overrides.json is a partial object deep-merged
  // over the assembled dataset. Absent today, so this is a no-op until corrections exist.
  const ovPath = join(dir, "overrides.json");
  if (existsSync(ovPath)) {
    try {
      deepMerge(ds, JSON.parse(readFileSync(ovPath, "utf8")));
    } catch {
      /* ignore a malformed overrides file */
    }
  }
  return ds;
}

// ---- Tool definitions advertised to Claude (data tools only) -----------------
// submit_answer is defined by the engine, since it carries the answer contract.

const METRIC_KEYS = Object.keys(METRICS); // median_household_income, ... unemployment_rate

const COUNTIES_PROP = {
  type: "array",
  items: { type: "string" },
  description: 'Georgia county names, e.g. ["Liberty","Chatham","Bryan"]. Omit for Liberty County only (the home county).',
};

const ZIPS_PROP = {
  type: "array",
  items: { type: "string" },
  description:
    'US 5-digit ZIP codes, e.g. ["31313","31320"]. Census publishes ZIP-level data as ZCTAs (ZIP Code Tabulation Areas — its approximation of ZIP areas), 5-year estimates ONLY — say "ZCTA"/"ZIP-code area" when presenting. May be combined with counties in one call. ONLY the census tools accept zips; BLS/BEA/EIA/HUD do not publish ZIP-level data.',
};

export const DATA_TOOLS = [
  {
    name: "find_nearby_counties",
    description:
      "Resolve which counties are 'nearby' a county using the authoritative Census County Adjacency File (counties that share a border). Use this WHENEVER the user says nearby / neighboring / surrounding / adjacent / bordering counties without naming them — do NOT guess the set from memory. Returns the bordering counties (names + FIPS); then fetch the requested metric for those PLUS the focus county. Defaults to Liberty.",
    input_schema: {
      type: "object",
      properties: { county: { type: "string", description: "The county whose neighbors you want (default Liberty)." } },
    },
  },
  {
    name: "census_search",
    description:
      "Search the US Census ACS variable catalog for a concept — income, poverty, education, housing, age, rent, commute, race, occupation, ANY demographic/social/economic topic Census publishes. Returns candidate variables with their codes, labels, and concepts. There is NO fixed metric list: this is how you discover the right variable. Read the candidates, pick the one whose label/concept best matches the user's intent, then call census_fetch with its code. State which variable you used in your answer.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'The concept to look up, e.g. "median household income", "percent of people below poverty", "bachelor\'s degree or higher", "median gross rent".',
        },
      },
      required: ["query"],
    },
  },
  {
    name: "census_fetch",
    description:
      "Fetch real ACS values for specific Census variable code(s) across counties AND/OR ZIP codes (as ZCTAs). Use the codes returned by census_search. Returns each value with a grounding_id you MUST cite, plus an area_id usable in a choropleth block. Defaults to Liberty County if no counties or zips are given.",
    input_schema: {
      type: "object",
      properties: {
        variables: {
          type: "array",
          items: { type: "string" },
          description: 'ACS variable codes from census_search, e.g. ["B19013_001E"]. You may fetch several at once.',
        },
        counties: COUNTIES_PROP,
        zips: ZIPS_PROP,
      },
      required: ["variables"],
    },
  },
  {
    name: "census_timeseries",
    description:
      "Fetch an ACS variable OVER TIME (year-by-year) for one or more counties — use this for trend / over-time / 'since YYYY' / history questions. Defaults to 5-year estimates (complete and comparable across all counties and years; they OVERLAP, so label them rolling 5-year). For a TRUE non-overlapping annual series pass product:'acs1' — but 1-year only exists for larger areas and may have gaps (the result lists them; the 2020 1-year was never released). Returns one grounded point per county per year — render a line chart. Use a variable code from census_search.",
    input_schema: {
      type: "object",
      properties: {
        variable: { type: "string", description: "ACS variable code from census_search, e.g. B19013_001E." },
        counties: COUNTIES_PROP,
        zips: ZIPS_PROP,
        start_year: { type: "integer", description: "First year of the series (default ~10 years back)." },
        end_year: { type: "integer", description: "Last year (default = latest available)." },
        product: { type: "string", enum: ["auto", "acs5", "acs1"], description: "auto/acs5 = complete 5-year (default); acs1 = true 1-year annual series (large areas only, may have gaps; NOT available for zips — zips force 5-year)." },
      },
      required: ["variable"],
    },
  },
  {
    name: "get_economic_indicator",
    description:
      "Fetch GDP (BEA) or the unemployment rate (BLS) for one or more counties, with FRED as automatic fallback. For income, population, housing, education, poverty, age, commute, and every other Census/ACS topic, use census_search + census_fetch instead — NOT this tool. Returns the real value plus a grounding_id you MUST cite.",
    input_schema: {
      type: "object",
      properties: {
        metric: {
          type: "string",
          enum: METRIC_KEYS,
          description: "Which indicator: gdp or unemployment_rate.",
        },
        counties: COUNTIES_PROP,
      },
      required: ["metric"],
    },
  },
  {
    name: "qcew_industry_data",
    description:
      "County employment, wages, and establishment counts BY NAICS industry sector, from BLS QCEW. Use for ANY industry/sector question — 'manufacturing employment', 'average weekly wage in transportation & warehousing', 'which sectors are biggest', 'retail establishments'. Returns the all-industries total plus each NAICS sector split by ownership (Private vs Federal/State/Local government); for industry questions the Private row is usually the relevant one. Cite values by their grounding ids, naming the sector, ownership, and year. Fetches one county at a time (pass several to compare).",
    input_schema: {
      type: "object",
      properties: {
        counties: COUNTIES_PROP,
        year: { type: "integer", description: "Data year (default = latest available, ~2023)." },
      },
    },
  },
  {
    name: "bea_search",
    description:
      "Search BEA's Regional county catalog for an economic-accounts concept: county GDP (and GDP by industry), total & per-capita PERSONAL income (BEA's measure — broader than Census money income, includes transfers & investment income), personal-income components (earnings by industry, transfer receipts, dividends/interest/rent), and BEA employment. Returns candidate (table, line) pairs with descriptions — pick one and call bea_fetch. For Census 'money income' (median household / per-capita money income) use census_search instead; these BEA measures are different.",
    input_schema: {
      type: "object",
      properties: { query: { type: "string", description: 'e.g. "per capita personal income", "earnings by industry", "dividends interest and rent", "GDP".' } },
      required: ["query"],
    },
  },
  {
    name: "bea_fetch",
    description:
      "Fetch a BEA Regional series for a (table, linecode) returned by bea_search, across one or more counties and years. Returns a grounded point per year — use the latest for a single value, or all points for a trend line. Names the BEA table + line as the source.",
    input_schema: {
      type: "object",
      properties: {
        table: { type: "string", description: "BEA table code from bea_search, e.g. CAINC1." },
        linecode: { type: "string", description: "BEA line code from bea_search, e.g. 3." },
        counties: COUNTIES_PROP,
        start_year: { type: "integer", description: "First year (default 2017)." },
        end_year: { type: "integer", description: "Last year (default latest)." },
      },
      required: ["table", "linecode"],
    },
  },
  {
    name: "unemployment_timeseries",
    description:
      "Annual-average unemployment rate OVER TIME for one or more Georgia counties (BLS Local Area Unemployment Statistics). Use it for 'how has unemployment changed / trend / since YYYY' questions. Returns one grounded point per year per county; render it as a line chart with one series per county. It returns ANNUAL averages only — never monthly values — and only at county level, so it cannot answer city, ZIP/ZCTA, or sub-county questions. For a single point-in-time unemployment rate rather than a trend, use get_economic_indicator instead.",
    input_schema: {
      type: "object",
      properties: {
        counties: COUNTIES_PROP,
        start_year: { type: "integer", description: "First year (default ~10 back)." },
        end_year: { type: "integer", description: "Last year (default latest)." },
      },
    },
  },
  {
    name: "qcew_timeseries",
    description:
      "One NAICS industry sector's employment, wage, or establishment count OVER TIME for a county (BLS QCEW) — use for 'how has manufacturing employment changed', 'transportation wages over time'. Get the naics_code from qcew_industry_data first. Returns one grounded point per year; render a line chart.",
    input_schema: {
      type: "object",
      properties: {
        counties: COUNTIES_PROP,
        naics_code: { type: "string", description: 'NAICS sector code from qcew_industry_data, e.g. "31-33" (manufacturing), or "10" for all industries.' },
        ownership: { type: "string", enum: ["5", "1", "2", "3", "0"], description: "Ownership code: 5=Private (default for industry questions), 1/2/3=Federal/State/Local govt, 0=all (only valid for total)." },
        measure: { type: "string", enum: ["employment", "avg_weekly_wage", "avg_annual_pay", "establishments"], description: "Which metric to trend (default employment)." },
        start_year: { type: "integer", description: "First year (default ~6 back)." },
        end_year: { type: "integer", description: "Last year (default latest)." },
      },
      required: ["naics_code"],
    },
  },
  {
    name: "get_electricity_price",
    description:
      "Average retail electricity price (cents per kWh) by sector (industrial / commercial / residential), from EIA — a key site-selection cost. STATE-LEVEL: for a Liberty County question this is the Georgia rate, so SAY SO explicitly. Returns the latest value, or a year range for a trend (line chart).",
    input_schema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Two-letter state (default GA — Liberty County's state)." },
        sector: { type: "string", enum: ["industrial", "commercial", "residential", "all"], description: "Default industrial." },
        start_year: { type: "integer", description: "First year (omit for just the latest)." },
        end_year: { type: "integer", description: "Last year (default latest)." },
      },
    },
  },
  {
    name: "get_fair_market_rent",
    description:
      "HUD Fair Market Rent — the rent standard HUD sets for housing assistance (≈40th-percentile gross rent), by bedroom size, for a county's HUD metro/FMR area. Use for housing-cost questions about Fair Market Rent. This is a DIFFERENT measure than Census 'median gross rent' (an actual median) — name it 'HUD Fair Market Rent' and don't conflate them. Returns grounded rents (efficiency, 1–4 bedroom).",
    input_schema: {
      type: "object",
      properties: {
        counties: COUNTIES_PROP,
        year: { type: "integer", description: "FMR fiscal year (default = latest available)." },
      },
    },
  },
  {
    name: "get_lcda_fact",
    description:
      "Look up an LCDA-specific fact from the internal dataset (from comegrow.global): SITES_AND_BUILDINGS — the authoritative per-property list from LCDA's GIS (each site/building's status [Active/Inactive], acreage, building sq ft, Foreign Trade Zone / Opportunity Zone / TIF flags, rail access & carrier, site certification, zoning, ownership, lat/long, sale price; system-of-record for property attributes); industrial_parks (older curated park list); major employers & headcounts; local economic indicators (cost-of-living, Fort Stewart); INCENTIVES & tax credits (Military Zone Tax Credit, Job Tax Credit tier, tax climate); WORKFORCE (area labor pool by commute radius, military spouses); LOGISTICS (port distances, I-95 access); or contact (incl. named LCDA staff). Use this for Liberty-County-specific facts the federal agencies don't publish. Returns values with grounding_ids to cite. (Sites/incentive/workforce/logistics figures are LCDA-published — say so.)",
    input_schema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["industrial_parks", "sites_and_buildings", "major_employers", "economic_indicators", "incentives", "workforce", "logistics", "climate", "permitting", "utilities", "contact"],
          description: "Which part of the LCDA dataset to read.",
        },
        query: {
          type: "string",
          description: "Optional case-insensitive filter (e.g. an employer name, sector, or park name).",
        },
      },
      required: ["category"],
    },
  },
  {
    name: "get_esri_area_data",
    description:
      "Current-year (2025) demographic & economic ESTIMATES for Liberty County, its 8 cities, and 4 drive-time labor-shed rings from I-95 Exit 76 — from ESRI GeoEnrichment (via LCDA's GIS). Use for: figures more current than ACS (ESRI 2025 estimates / 2030 forecasts), CITY-level breakdowns (Hinesville, Midway, Fort Stewart, …), and DRIVE-TIME labor-shed totals (15/30/45/60-min). Topics: population_age, race_ethnicity, households, income, income_wealth, housing, education, labor_force, occupation (by SOC), industry (by NAICS), marital_status, key_facts. These are MODELED vendor estimates (sourced=false) — NOT Census/ACS; for authoritative ACS figures use the census tools instead. Also returns the area's top Tapestry segments (a directional lifestyle model — say so).",
    input_schema: {
      type: "object",
      properties: {
        geography: {
          type: "string",
          description:
            'Area name (default "Liberty County"). One of: Liberty County, Hinesville, Midway, Walthourville, Riceboro, Flemington, Allenhurst, Gumbranch, Fort Stewart CDP, or a drive-time ring "Exit 76 — 15-min drive" / 30-min / 45-min / 60-min.',
        },
        topic: {
          type: "string",
          enum: ["population_age", "race_ethnicity", "households", "income", "income_wealth", "housing", "education", "labor_force", "occupation", "industry", "marital_status", "key_facts"],
          description: "Which topic group to return. Omit for key_facts (headline summary).",
        },
      },
      required: [],
    },
  },
  {
    name: "geocode",
    description:
      "Resolve a US address or place name to a map location (authoritative coordinates) — REQUIRED before putting any non-LCDA-property location on a map. Primary: the US Census Bureau geocoder (addresses); fallback: OpenStreetMap Nominatim (landmarks/place names). Returns a location_id plus the matched address and confidence. Use the location_id in a map block marker. If no confident match is returned, do NOT place a pin — say the location couldn't be resolved. (LCDA properties do NOT need geocoding — get_lcda_fact sites_and_buildings items already include a location_id.)",
    input_schema: {
      type: "object",
      properties: {
        place: { type: "string", description: 'Address or place, e.g. "100 Main St, Hinesville, GA" or "Georgia Ports Authority, Savannah".' },
      },
      required: ["place"],
    },
  },
  {
    name: "search_lcda_site",
    description:
      "Full-text search of LCDA's own website (comegrow.global) — 102 pages of LCDA-published narrative. Use for QUALITATIVE / descriptive Liberty-County questions NOT covered by the structured categories: how the rail / road / port network works in detail, strategic assets, the site-selection process, FAQs, program descriptions, 'tell me about X'. Returns the most relevant page passages with source URLs. These are LCDA-published prose (not independently verified): answer qualitatively and attribute to LCDA's website. This tool GROUNDS NOTHING — do NOT state any statistic or dollar figure from a passage as a verified number; route every number to the agency tools (Census/BLS/BEA/EIA/HUD) or get_lcda_fact.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or a short phrase, e.g. 'rail shortline access', 'strategic assets', 'foreign trade zone', 'broadband'." },
      },
      required: ["query"],
    },
  },
];

// ---- Executors ---------------------------------------------------------------

// get_esri_area_data: curated ESRI GeoEnrichment current-year estimates by geography +
// topic. Numeric values are grounded with an explicit "ESRI estimate" source label so
// they are never confused with Census/ACS. Full raw is retained in sources/esri/.
function getEsriAreaData(args, { ground, dataset, log }) {
  const ds = dataset?.esri_area_data;
  if (!ds || !Array.isArray(ds.geographies)) return { error: "ESRI area dataset is not available on this server." };
  const geos = ds.geographies;
  const q = (args.geography || "Liberty County").trim().toLowerCase();
  const geo =
    geos.find((g) => g.name.toLowerCase() === q || g.slug === q) ||
    geos.find((g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase())) ||
    geos.find((g) => g.slug === "liberty-county");
  if (!geo) return { error: `Geography "${args.geography}" not found. Available: ${geos.map((g) => g.name).join(", ")}.` };

  const topics = geo.tier2 || {};
  const topic = args.topic && topics[args.topic] ? args.topic : null;
  const selected = topic ? { [topic]: topics[topic] } : topics;
  log?.step(`ESRI area data: ${geo.name}${topic ? ` / ${topic}` : " / all topics"} (ESRI 2025 current-year estimates / 2030 forecasts, labeled).`);

  const data = {};
  for (const [t, vars] of Object.entries(selected)) {
    data[t] = (vars || []).map((v) => ({
      label: v.label,
      value: v.value, // the ACTUAL number — use it to rank / compare / pick a top-N
      grounding_id: ground({
        label: `${geo.name} — ${v.label}`,
        value: v.value,
        source: "esri-geoenrichment",
        source_name: `ESRI GeoEnrichment (${v.source}), via LCDA giswebtechguru`,
        as_of: v.source,
        sourced: false,
        note: "ESRI modeled estimate — not measured/Census. Present as an ESRI estimate, not an ACS figure.",
      }),
    }));
  }
  return {
    geography: geo.name,
    level: geo.level,
    topic: topic || "all",
    data,
    tapestry_segments: geo.tier3_summary || [],
    note: "ESRI current-year (2025) estimates / 2030 forecasts — LCDA-published via vendor (ESRI GeoEnrichment), sourced=false; NOT Census/ACS (for authoritative ACS figures use the census tools). Each item is {label, value, grounding_id}: value is the ACTUAL number — use it to RANK, compare, or pick a top-N — and every claim must carry that value AND cite its grounding_id. Call them ESRI estimates. Tapestry segments are a directional lifestyle model — state that explicitly.",
  };
}

// geocode: resolve an address/place to authoritative coordinates and REGISTER it as
// a location (locN). Map markers may only reference registered locations, so this is
// the only path for a non-property pin. Census Bureau geocoder first (addresses);
// Nominatim fallback (landmarks). Never guesses: no confident match → no location.
async function geocodeTool(args, { location, log }) {
  const place = (args.place || "").trim();
  if (!place) return { error: "geocode needs a non-empty place or address." };
  if (!location) return { error: "Map locations are not supported in this context." };

  // 1) US Census geocoder — authoritative for street addresses.
  try {
    const u = new URL("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
    u.searchParams.set("address", place);
    u.searchParams.set("benchmark", "Public_AR_Current");
    u.searchParams.set("format", "json");
    const r = await fetch(u, { headers: { "User-Agent": "LCDA-QA/0.1" } });
    if (r.ok) {
      const j = await r.json();
      const m = j?.result?.addressMatches?.[0];
      if (m?.coordinates) {
        const id = location({ name: m.matchedAddress || place, lat: m.coordinates.y, lng: m.coordinates.x, source: "US Census Bureau geocoder" });
        log?.step(`Geocoded "${place}" via the US Census geocoder → ${m.matchedAddress}.`);
        return { location_id: id, matched: m.matchedAddress, source: "US Census Bureau geocoder", confidence: "high (exact address match)" };
      }
    }
  } catch (e) {
    log?.warn(`Census geocoder failed for "${place}" (${e.message}); trying Nominatim.`);
  }

  // 2) Nominatim — landmarks / place names. Polite single query w/ UA per usage policy.
  try {
    const u = new URL("https://nominatim.openstreetmap.org/search");
    u.searchParams.set("q", place);
    u.searchParams.set("format", "json");
    u.searchParams.set("limit", "3");
    u.searchParams.set("countrycodes", "us");
    const r = await fetch(u, { headers: { "User-Agent": "LCDA-QA/0.1 (economic development Q&A; contact info@comegrow.global)" } });
    if (r.ok) {
      const hits = await r.json();
      const h = hits?.[0];
      if (h?.lat && h?.lon) {
        const id = location({ name: h.display_name, lat: parseFloat(h.lat), lng: parseFloat(h.lon), source: "OpenStreetMap Nominatim" });
        log?.step(`Geocoded "${place}" via Nominatim → ${h.display_name.slice(0, 80)}.`);
        return {
          location_id: id,
          matched: h.display_name,
          source: "OpenStreetMap Nominatim",
          confidence: hits.length > 1 ? "medium — multiple candidates; the top match was used. State the matched name so the user can confirm." : "high",
          other_candidates: hits.slice(1).map((x) => x.display_name),
        };
      }
    }
  } catch (e) {
    log?.warn(`Nominatim failed for "${place}": ${e.message}`);
  }

  log?.warn(`Could not geocode "${place}" — no pin will be placed.`);
  return { error: `Could not resolve "${place}" to coordinates (tried the US Census geocoder and OpenStreetMap Nominatim). Do not place a marker for it; tell the user it couldn't be located.` };
}

// search_lcda_site: dependency-free BM25 keyword search over the 102 LCDA website
// documents (comegrow.global). Returns relevant page passages for QUALITATIVE answers.
// It GROUNDS NOTHING — numbers in an answer must still come from a data tool.
const LCDA_STOP = new Set(
  "the a an and or of to in on for with at by from is are was were be been being this that these those it its as into about over under your you our their they we he she his her them than then so such not no can will would more most less few many much any all each both other some how what which who whom whose when where why have has had do does did".split(" "),
);
// Strip leftover Divi page-builder boilerplate that the scraper captured, so it never
// lands in a returned excerpt.
const LCDA_BOILERPLATE = /(?:you can )?(?:even )?apply custom css to this text in the module advanced settings\.?|\bclick here\b/gi;
const stripBoilerplate = (t) => (t || "").replace(LCDA_BOILERPLATE, " ").replace(/\s{2,}/g, " ").trim();
// Reusable BM25 keyword search over the LCDA website documents. Returns the top
// `limit` page passages [{url, title, excerpt}] (empty if no searchable terms or
// no hits). Shared by the search_lcda_site tool AND by get_lcda_fact, which
// auto-attaches the matching page passages so a structured answer always carries
// the site's qualitative narrative too.
function searchDocuments(query, docs, { limit = 4 } = {}) {
  if (!docs?.length) return [];
  const tok = (s) => (s || "").toLowerCase().match(/[a-z0-9][a-z0-9'-]+/g) || [];
  const qterms = [...new Set(tok(query).filter((t) => t.length > 2 && !LCDA_STOP.has(t)))];
  if (!qterms.length) return [];

  const N = docs.length;
  const bodyOf = (d) => d.text || d.content || d.body || "";
  // title weighted 2x by repetition
  const docToks = docs.map((d) => tok(`${d.title || ""} ${d.title || ""} ${bodyOf(d)}`));
  const lens = docToks.map((t) => t.length);
  const avg = lens.reduce((s, n) => s + n, 0) / N || 1;
  const df = {}, idf = {};
  for (const t of qterms) df[t] = docToks.filter((dt) => dt.includes(t)).length;
  for (const t of qterms) idf[t] = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
  const k1 = 1.5, b = 0.75;

  const ranked = docs
    .map((d, i) => {
      const counts = {};
      for (const w of docToks[i]) if (df[w] !== undefined) counts[w] = (counts[w] || 0) + 1;
      let score = 0;
      for (const t of qterms) {
        const tf = counts[t] || 0;
        if (tf) score += idf[t] * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * lens[i]) / avg)));
      }
      return { d, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const excerpt = (text) => {
    const lc = text.toLowerCase();
    let best = -1, bestPos = 0;
    for (let p = 0; p < Math.max(1, text.length); p += 120) {
      const win = lc.slice(p, p + 480);
      const hits = qterms.reduce((s, t) => s + (win.includes(t) ? 1 : 0), 0);
      if (hits > best) { best = hits; bestPos = p; }
    }
    const start = Math.max(0, bestPos - 60);
    let snip = text.slice(start, start + 480).replace(/\s+/g, " ").trim();
    if (start > 0) snip = "… " + snip;
    if (start + 480 < text.length) snip += " …";
    return snip;
  };

  return ranked.map((x) => ({ url: x.d.url, title: x.d.title, excerpt: excerpt(stripBoilerplate(bodyOf(x.d))) }));
}

function searchLcdaSite(args, { dataset, log }) {
  const docs = dataset?.documents || [];
  if (!docs.length) return { error: "The LCDA site corpus is not available on this server." };
  const results = searchDocuments(args.query, docs);
  if (!results.length) return { query: args.query, results: [], note: "No searchable terms or no matching page — rephrase with concrete keywords." };
  log?.step(`Searched LCDA site for "${args.query}" — ${results.length} page(s): ${results.map((r) => (r.url || "").replace(/^https?:\/\/comegrow\.global/, "") || "/").join(", ")}.`);
  return {
    query: args.query,
    results,
    note: "LCDA website passages (comegrow.global) — LCDA-published, not independently verified. Use for a QUALITATIVE/descriptive answer and attribute it to \"LCDA's website.\" Do NOT state any statistic or dollar amount from these passages as a verified number — this tool grounds nothing; for any figure use the agency tools (Census/BLS/BEA/EIA/HUD) or get_lcda_fact. If the question is fundamentally about a number, this is the wrong tool.",
  };
}

async function getEconomicIndicator(args, { ground, log }) {
  const metric = args.metric;
  const def = METRICS[metric];
  if (!def) return { error: `Unknown metric "${metric}". Valid metrics: ${METRIC_KEYS.join(", ")}.` };

  const names = Array.isArray(args.counties) && args.counties.length ? args.counties : ["Liberty"];
  log?.step(`Fetching ${def.label} for: ${names.join(", ")}.`);

  const results = [];
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) {
      log?.warn(`  ${name}: ${rc.reason}`);
      results.push({ county: name, available: false, reason: rc.reason });
      continue;
    }
    const res = await resolveMetric(metric, { geo: rc.geo, log });
    if (!res.ok || res.value == null) {
      const tried = res.attempts?.map((a) => a.source).join(", ") || "none";
      log?.warn(`  ${rc.geo.name}: no source could provide ${def.label} (tried ${tried}).`);
      results.push({ county: rc.geo.name, available: false, reason: `No source could provide ${def.label} (tried ${tried}).` });
      continue;
    }
    const id = ground({
      label: `${rc.geo.name} — ${def.label}`,
      value: res.value,
      unit: res.unit || def.unit,
      source: res.source,
      source_name: res.source_name,
      source_url: res.source_url,
      as_of: res.as_of,
      sourced: true,
    });
    log?.ok(`  ${rc.geo.name}: ${res.value} ${res.unit || def.unit} via ${res.source} (${res.as_of ?? "n/a"}) → ${id}`);
    results.push({
      county: rc.geo.name,
      grounding_id: id,
      value: res.value,
      unit: res.unit || def.unit,
      source: res.source,
      source_name: res.source_name,
      as_of: res.as_of,
    });
  }

  return {
    metric,
    label: def.label,
    unit: def.unit,
    results,
    note: "Cite each value in a claim via its grounding_id. Counties marked available:false have no authoritative figure — list them in data_gaps, do not estimate.",
  };
}

// Ground a {value, unit} measure from the internal dataset. Returns
// {value, unit, grounding_id} (or null) — the VALUE must travel with the id:
// the model can only claim numbers it was actually given, so an id without its
// value makes every claim unverifiable by construction (the bug behind the
// 2026-06-11 employers refusal: claims came back value:null and the verifier
// rightly rejected them all three times).
function groundMeasure(ground, label, measure, prov) {
  if (!measure || measure.value == null) return null;
  const grounding_id = ground({
    label,
    value: measure.value,
    unit: measure.unit,
    source: "lcda-internal",
    source_name: "LCDA website (comegrow.global)",
    source_url: prov?.source_url,
    as_of: prov?.as_of,
    sourced: prov?.sourced ?? false,
    note: prov?.sourced === false ? "Self-reported by LCDA." : undefined,
  });
  return { value: measure.value, unit: measure.unit, grounding_id };
}

// For these LCDA topics the structured infographic data is only a SLICE; the
// matching comegrow.global page lists programs/details the infographics omit. The
// query surfaces that page so get_lcda_fact returns BOTH. (economic_indicators
// and contact are omitted: agency-comparable / already-complete, no page to add.)
const LCDA_SITE_QUERY = {
  incentives: "incentives tax credits exemptions abatements bonds financing",
  workforce: "workforce labor pool training employees commute",
  logistics: "logistics port rail interstate highway airport distribution",
  climate: "climate weather temperature precipitation",
  permitting: "permitting permits process timeline zoning",
  utilities: "utilities water sewer electric power natural gas broadband",
  industrial_parks: "industrial parks sites available land acreage",
  sites_and_buildings: "available sites buildings properties spec acreage",
  major_employers: "major employers industries companies manufacturers",
};

// Auto-attach the matching site narrative so a structured answer ALWAYS carries
// the programs/details the infographics omit — completeness no longer depends on
// the model remembering to also call search_lcda_site (the gap behind the
// incentives miss). Grounds nothing: the attached passages are qualitative only.
function getLcdaFact(args, ctx) {
  const result = getLcdaFactCore(args, ctx);
  const q = LCDA_SITE_QUERY[args.category];
  const docs = ctx?.dataset?.documents;
  if (q && docs?.length && !result.error) {
    const passages = searchDocuments(q, docs, { limit: 3 });
    if (passages.length) {
      result.site_context = {
        passages,
        note: 'ALSO from LCDA\'s website (comegrow.global), attached automatically: qualitative program/detail context the structured figures above do NOT capture (e.g. additional incentive programs, exemptions, services). Weave the relevant items into your answer attributed to "LCDA\'s website" so it covers BOTH the structured facts and the site\'s programs. GROUNDS NOTHING — never state a number from these passages as a verified figure; only the grounded values above carry numbers.',
      };
      ctx?.log?.step(`Attached ${passages.length} LCDA site passage(s) to the ${args.category} facts for completeness.`);
    }
  }
  return result;
}

function getLcdaFactCore(args, { ground, dataset, log, location }) {
  if (!dataset) return { error: "The internal LCDA dataset is not available on this server." };
  const q = (args.query || "").trim().toLowerCase();
  const match = (s) => !q || String(s ?? "").toLowerCase().includes(q);
  log?.step(`Reading LCDA dataset: ${args.category}${q ? ` (filter: "${args.query}")` : ""}.`);

  switch (args.category) {
    case "industrial_parks": {
      const parks = (dataset.parks || []).filter((p) => match(p.name) || match(p.highway_access));
      return {
        category: "industrial_parks",
        items: parks.map((p) => ({
          name: p.name,
          // Pass the park record's real provenance (page as_of + sourced:false), not a
          // url-only stub — a stub grounded these with NO vintage, so acreage rendered
          // undated while every other LCDA measure showed one. Available acreage is the
          // most volatile figure here (a site gets leased), so an undated value is the
          // one most likely to mislead.
          total_acreage: groundMeasure(ground, `${p.name} — total acreage`, p.acreage_total, p.provenance || { source_url: p.url }),
          available_acreage: groundMeasure(ground, `${p.name} — available acreage`, p.acreage_available, p.provenance || { source_url: p.url }),
          drive_minutes_to_port: groundMeasure(ground, `${p.name} — drive time to port`, p.drive_time_port, p.provenance || { source_url: p.url }),
          highway_access: p.highway_access || null,
          certification: p.certification || null,
          occupants: p.occupants || [],
        })),
        note: "Numeric fields are {value, unit, grounding_id} (or null if the dataset lacks them). Use value in the claim EXACTLY and cite grounding_id; never state acreage/time without a claim.",
      };
    }
    case "sites_and_buildings": {
      const sites = (dataset.sites_and_buildings || []).filter(
        (p) => match(p.name) || match(p.city) || match(p.subtype) || match(p.status) || match(p.zoning_site) || match(p.zoning_building) || match(p.ownership),
      );
      const prov = {
        source: "lcda-gis",
        source_name: "LCDA GIS (giswebtechguru) — Properties layer, TenantId 118",
        as_of: dataset.gis_meta?.retrieved,
        sourced: false,
        note: "From LCDA's live GIS property system (system-of-record for property attributes); LCDA-published, not independently verified.",
      };
      const gm = (label, value, unit) => (value == null ? null : { value, grounding_id: ground({ label, value, unit, ...prov }) });
      return {
        category: "sites_and_buildings",
        count: sites.length,
        items: sites.map((p) => ({
          name: p.name,
          status: p.status,
          type: p.type,
          subtype: p.subtype,
          address: p.address,
          city: p.city,
          county: p.county,
          state: p.state,
          // location_id: use in a map block marker to show this property on a map.
          location_id:
            location && p.latitude != null && p.longitude != null
              ? location({ name: p.name, lat: p.latitude, lng: p.longitude, source: "LCDA GIS", status: p.status, subtype: p.subtype })
              : null,
          available_acres: gm(`${p.name} — available acres`, p.available_acres, "acres"),
          building_sqft: gm(`${p.name} — building sq ft`, p.building_sqft, "sq ft"),
          sale_price: gm(`${p.name} — sale price`, p.sale_price, "$"),
          interstate_nearest_miles: gm(`${p.name} — miles to I-95`, p.interstate_nearest_miles, "miles"),
          airport_nearest_miles: gm(`${p.name} — miles to nearest airport`, p.airport_nearest_miles, "miles"),
          rail_access: p.rail_access,
          rail_carrier: p.rail_carrier,
          foreign_trade_zone: p.foreign_trade_zone,
          opportunity_zone: p.opportunity_zone,
          tif_area: p.tif_area,
          zoning: p.zoning_site || p.zoning_building || null,
          certified_site: p.certified_site,
          competitive_site: p.competitive_site,
          ownership: p.ownership,
          for_sale: p.for_sale,
          for_lease: p.for_lease,
          data_quality_notes: p.data_quality_notes,
        })),
        note: "LCDA GIS property records — system-of-record for property attributes (LCDA-published, sourced=false). Numeric fields (acres, sq ft, price, distances) are {value, grounding_id}: use value to rank/compare and put it in the claim; cite grounding_id. Booleans/text (status, FTZ, Opportunity Zone, TIF, zoning, ownership, rail carrier) may be stated directly. status 'Inactive' = not currently marketed as available — say so. Where a figure conflicts with an LCDA infographic, this GIS value wins.",
      };
    }
    case "major_employers": {
      const emp = (dataset.employers || []).filter((e) => match(e.name) || match(e.sector));
      return {
        category: "major_employers",
        items: emp.map((e) => ({
          name: e.name,
          sector: e.sector || null,
          employees: groundMeasure(ground, `${e.name} — employees`, e.employees, e.provenance),
          year_arrived: e.year_arrived ?? null,
        })),
        note: "employees is {value, grounding_id} — the claim's value must be EXACTLY that value, citing the grounding_id. year_arrived is a calendar year and may be stated directly.",
      };
    }
    case "economic_indicators": {
      const inds = (dataset.indicators || []).filter((i) => match(i.label) || match(i.category));
      return {
        category: "economic_indicators",
        items: inds.map((i) => ({
          key: i.key,
          label: i.label,
          category: i.category,
          value: groundMeasure(ground, i.label, i.measure, i.provenance),
          raw_text: i.measure?.value == null ? i.measure?.raw ?? null : null, // ranges like "15,000 – 20,000"
        })),
        note: "value is {value, unit, grounding_id} (null when the figure is a non-numeric range). Claim EXACTLY that value, citing grounding_id. When it is null, do NOT cite raw_text as a number — describe it qualitatively at most, and note it in data_gaps.",
      };
    }
    case "contact": {
      return {
        category: "contact",
        contact: dataset.contact || null,
        lcda_contacts: (dataset.lcda_contacts || []).filter((c) => match(c.name) || match(c.title)),
        note: "Contact details are text; no numeric claims needed. lcda_contacts are named LCDA EDO staff from the GIS (name, title, phone, email).",
      };
    }
    case "incentives":
    case "workforce":
    case "logistics":
    case "climate":
    case "permitting":
    case "utilities": {
      const items = (dataset[args.category] || []).filter((it) => match(it.name) || match(it.summary));
      return {
        category: args.category,
        items: items.map((it) => ({
          name: it.name,
          summary: it.summary,
          facts: it.facts || [],
          measures: (it.measures || []).map((m) => ({
            label: m.label,
            value: m.value,
            unit: m.unit,
            // Don't ground a null measure — a null value can't be a verified claim (matches groundMeasure's guard).
            grounding_id: m.value == null ? null : ground({
              label: m.label,
              value: m.value,
              unit: m.unit,
              source: "lcda-internal",
              source_name: `LCDA website (comegrow.global) — ${it.name} infographic`,
              source_url: it.provenance?.source_page,
              as_of: it.provenance?.as_of,
              sourced: false,
              note: "Self-reported by LCDA in an infographic image; not cross-checked against an external agency.",
            }),
          })),
        })),
        note: "LCDA self-reported figures read from infographics (not cross-checked against an external agency). Cite each numeric value via its measure grounding_id; the plain-text 'facts' may be stated directly. Say these are LCDA-published figures.",
      };
    }
    default:
      return { error: `Unknown category "${args.category}".` };
  }
}

// find_nearby_counties: authoritative bordering counties (no grounding — it's a
// geography lookup; the metric values come from the data tools).
async function findNearbyCounties(args, { log }) {
  const rc = await resolveCounty(args.county || "Liberty", { log });
  if (!rc.ok) return { error: rc.reason };
  const neighbors = await adjacentCounties(rc.geo, { log });
  if (!neighbors.length) return { focus: rc.geo.name, neighbors: [], note: "No adjacency data available." };
  log?.step(`Nearby = ${neighbors.length} counties bordering ${rc.geo.name} (Census Adjacency File): ${neighbors.map((n) => n.name).join(", ")}.`);
  return {
    focus: rc.geo.name,
    source: "US Census Bureau, County Adjacency File",
    neighbors,
    note: `These counties border ${rc.geo.name} per the Census Adjacency File. Fetch the requested metric for these PLUS ${rc.geo.name}, and state that "nearby" means counties adjacent per the Census Adjacency File.`,
  };
}

// census_search: discover the right ACS variable for a concept. Returns candidates
// for the agent to choose from; grounds nothing (it's a lookup, not a value fetch).
async function censusSearch(args, { log }) {
  const candidates = await searchCensusVariables(args.query, { limit: 8, log });
  if (!candidates.length) {
    return { query: args.query, candidates: [], note: "No ACS variable matched that concept. Try different wording, or tell the user it isn't published by Census at the county level." };
  }
  log?.step(`Census catalog: ${candidates.length} candidate variable(s) for "${args.query}".`);
  return {
    query: args.query,
    candidates,
    note: "Pick the variable whose label/concept best matches the user's intent, then call census_fetch with its code. Name the chosen variable in your answer.",
  };
}

// census_fetch: fetch chosen ACS variable(s) for counties and/or zips (ZCTAs);
// ground each value, and register each place as a choropleth AREA when the
// context supports areas (the agent's area registry — geometry resolves
// server-side from Census boundary files, never from the model).
async function censusFetch(args, { ground, log, area }) {
  const variables = (Array.isArray(args.variables) ? args.variables : [args.variables]).filter(Boolean);
  if (!variables.length) return { error: "census_fetch needs at least one ACS variable code (from census_search)." };
  const placeAsk = [...(args.counties?.length || args.zips?.length ? args.counties || [] : ["Liberty"]), ...(args.zips || []).map((z) => `zip ${z}`)];
  log?.step(`Fetching ACS ${variables.join(", ")} for: ${placeAsk.join(", ")}.`);
  const rows = await fetchCensusVariables(variables, args.counties, { zips: args.zips, log });
  const results = [];
  for (const r of rows) {
    const place = r.place || r.county;
    if (r.available === false) {
      log?.warn(`  ${place}: ${r.reason}`);
      results.push({ place, county: r.county, available: false, reason: r.reason });
      continue;
    }
    // Register the geography as an area (aN) so a choropleth block can reference it.
    const area_id = area && r.geo_type && r.geoid ? area({ type: r.geo_type, geoid: r.geoid, name: place }) : null;
    const values = r.values.map((v) => {
      const id = ground({
        label: `${place} — ${v.label}`,
        value: v.value,
        unit: v.unit,
        source: "census",
        source_name: `US Census Bureau, ${datasetLabel(v.dataset)} ${r.vintage} (${v.variable})${r.geo_type === "zcta" ? ", ZCTA level" : ""}`,
        source_url: "https://data.census.gov/",
        as_of: String(r.vintage),
        sourced: true,
      });
      log?.ok(`  ${place}: ${v.label} = ${v.value}${v.unit ? " " + v.unit : ""} → ${id}`);
      return { place, grounding_id: id, variable: v.variable, label: v.label, value: v.value, unit: v.unit };
    });
    results.push({ place, county: r.county, zcta: r.zcta, area_id, values });
  }
  return {
    results,
    note:
      "Cite each value via its grounding_id. The variable code + label ARE the source — name them (e.g. 'median household income, ACS B19013') so your choice is visible. " +
      "ZIP-level entries are ZCTAs (Census's approximation of ZIP areas, 5-year) — call them ZCTAs or ZIP-code areas. " +
      "Each entry's area_id can be used in a choropleth block to shade that county/ZCTA by a claim's value.",
  };
}

// census_timeseries: fetch an ACS variable year-by-year and ground each point.
async function censusTimeseries(args, { ground, log }) {
  const latest = await resolveAcsYear({ log });
  const endYear = Number.isInteger(args.end_year) ? args.end_year : latest;
  const startYear = Number.isInteger(args.start_year) ? args.start_year : endYear - 9;
  const placeAsk = [...(args.counties?.length || args.zips?.length ? args.counties || [] : ["Liberty"]), ...(args.zips || []).map((z) => `zip ${z}`)];
  log?.step(`Fetching ACS series ${args.variable} (${startYear}–${endYear}) for: ${placeAsk.join(", ")}.`);
  const r = await fetchCensusSeries(args.variable, args.counties, { zips: args.zips, product: args.product || "auto", startYear, endYear, log });
  if (r.error) return { error: r.error };
  const series = {};
  for (const [place, pts] of Object.entries(r.series)) {
    series[place] = pts.map((p) => {
      const id = ground({
        label: `${place} — ${r.label} (${p.year})`,
        value: p.value,
        unit: r.unit,
        source: "census",
        source_name: `US Census Bureau, ACS ${r.product === "acs1" ? "1-year" : "5-year"} ${p.year} (${r.variable})${place.startsWith("ZCTA ") ? ", ZCTA level" : ""}`,
        source_url: "https://data.census.gov/",
        as_of: String(p.year),
        sourced: true,
      });
      return { year: p.year, grounding_id: id, value: p.value };
    });
  }
  const total = Object.values(series).reduce((n, a) => n + a.length, 0);
  log?.ok(`  grounded ${total} year-point(s) across ${Object.keys(series).length} place(s); product ${r.product}, gaps [${r.gaps.join(", ")}].`);
  return {
    variable: r.variable,
    label: r.label,
    product: r.product,
    overlapping: r.overlapping,
    series,
    gaps: r.gaps,
    unresolved: r.unresolved,
    note:
      `${r.note} Cite each point via its grounding_id and render ONE line chart, tagging each point with series = the county name (one line per county). ` +
      `${r.overlapping ? "Add a source_note that these are overlapping rolling 5-year estimates. " : ""}` +
      `${r.gaps.length ? "Years with no data: " + r.gaps.join(", ") + " — leave those years absent; do NOT interpolate." : ""}`,
  };
}

// qcew_industry_data: county employment/wages/establishments by NAICS sector.
async function qcewIndustryData(args, { ground, log }) {
  const names = args.counties?.length ? args.counties : ["Liberty"];
  const year = Number.isInteger(args.year) ? args.year : 2023;
  const out = [];
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) { out.push({ county: name, available: false, reason: rc.reason }); continue; }
    log?.step(`Fetching QCEW ${year} industry data for ${rc.geo.name}.`);
    const s = await fetchQcewSectors(rc.geo, year, { log });
    if (!s.ok) { out.push({ county: rc.geo.name, available: false, reason: s.reason }); continue; }

    const groundRow = (row, label) => {
      const mk = (metric, value, unit) =>
        value == null
          ? null
          : ground({
              label: `${rc.geo.name} — ${label}: ${metric}`,
              value,
              unit,
              source: "bls",
              source_name: `US BLS QCEW ${year} (NAICS ${row.industry_code}, ${row.ownership})`,
              source_url: "https://www.bls.gov/cew/",
              as_of: String(year),
              sourced: true,
            });
      return {
        sector: row.title,
        naics: row.industry_code,
        ownership: row.ownership,
        employment: row.employment,
        employment_id: mk("employment", row.employment, "jobs"),
        avg_weekly_wage: row.avg_weekly_wage,
        avg_weekly_wage_id: mk("avg weekly wage", row.avg_weekly_wage, "$"),
        avg_annual_pay: row.avg_annual_pay,
        avg_annual_pay_id: mk("avg annual pay", row.avg_annual_pay, "$"),
        establishments: row.establishments,
        establishments_id: mk("establishments", row.establishments, "establishments"),
      };
    };

    const total = s.total ? groundRow(s.total, "Total, all industries (all ownerships)") : null;
    const sectors = s.sectors.slice(0, 25).map((row) => groundRow(row, `${row.title} (${row.ownership})`));
    log?.ok(`  ${rc.geo.name} QCEW ${year}: total employment ${s.total?.employment ?? "?"}; grounded ${sectors.length} sector rows.`);
    if (s.sectors.length > 25) log?.info(`  ${rc.geo.name} QCEW ${year}: ${s.sectors.length} sectors available — grounding only the top 25 by employment; the remaining ${s.sectors.length - 25} are omitted, so note incompleteness if the question is about ALL sectors.`);
    out.push({ county: rc.geo.name, year, total, sectors, truncated: s.sectors.length > 25 });
  }
  return {
    results: out,
    note: "QCEW by NAICS sector. For industry questions, the 'Private' ownership row is usually the figure you want; government ownerships appear where relevant (public education/health/admin). Cite values via their *_id grounding ids, naming the sector + ownership + year (e.g. 'Manufacturing, private — QCEW 2023').",
  };
}

// bea_search: discover the BEA (table, line) for a concept. Lookup only.
async function beaSearch(args, { log }) {
  const candidates = await searchBea(args.query, { limit: 8, log });
  if (!candidates.length) return { query: args.query, candidates: [], note: "No BEA Regional series matched. Try different wording, or use census_search if it's a Census 'money income' concept." };
  log?.step(`BEA catalog: ${candidates.length} candidate (table, line) pair(s) for "${args.query}".`);
  return { query: args.query, candidates, note: "Pick the (table, linecode) whose description best matches, then call bea_fetch. Name the table + line in your answer." };
}

// bea_fetch: fetch a BEA series for a (table, line) across counties/years; ground points.
async function beaFetch(args, { ground, log }) {
  const names = args.counties?.length ? args.counties : ["Liberty"];
  const startYear = Number.isInteger(args.start_year) ? args.start_year : 2017;
  const endYear = Number.isInteger(args.end_year) ? args.end_year : 2023;
  // human-readable line description for labels/provenance
  let lineDesc = `${args.table} line ${args.linecode}`;
  try {
    const ln = (await loadBeaLines(args.table, { log })).find((l) => String(l.linecode) === String(args.linecode));
    if (ln) lineDesc = ln.desc;
  } catch {}

  const results = [];
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) { results.push({ county: name, available: false, reason: rc.reason }); continue; }
    log?.step(`Fetching BEA ${args.table}/${args.linecode} (${lineDesc}) for ${rc.geo.name}, ${startYear}–${endYear}.`);
    const r = await fetchBeaSeries(args.table, args.linecode, rc.geo, { startYear, endYear, log });
    if (!r.ok) { results.push({ county: rc.geo.name, available: false, reason: r.reason }); continue; }
    const points = r.points.map((p) => {
      const id = ground({
        label: `${rc.geo.name} — ${lineDesc} (${p.year})`,
        value: p.value,
        unit: r.unit,
        source: "bea",
        source_name: `US BEA, Regional ${args.table} line ${args.linecode} — ${lineDesc}, ${p.year}`,
        source_url: "https://www.bea.gov/data/economic-accounts/regional",
        as_of: String(p.year),
        sourced: true,
      });
      return { year: p.year, grounding_id: id, value: p.value };
    });
    log?.ok(`  ${rc.geo.name}: ${points.length} year-point(s) for ${lineDesc}.`);
    results.push({ county: rc.geo.name, line: lineDesc, unit: r.unit, points });
  }
  return { table: args.table, linecode: String(args.linecode), line: lineDesc, results, note: "Cite each value via its grounding_id; for a single value use the latest year, for a trend plot all points as a line (multiple counties: ONE chart, series = county name per point). Name the BEA table + line (e.g. 'per-capita personal income, BEA CAINC1 line 3')." };
}

// unemployment_timeseries: annual LAUS unemployment per county per year.
async function unemploymentTimeseries(args, { ground, log }) {
  const endYear = Number.isInteger(args.end_year) ? args.end_year : new Date().getFullYear();
  const startYear = Number.isInteger(args.start_year) ? args.start_year : endYear - 10;
  const names = args.counties?.length ? args.counties : ["Liberty"];
  const series = {};
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) { series[name] = { available: false, reason: rc.reason }; continue; }
    log?.step(`Fetching LAUS unemployment series for ${rc.geo.name}, ${startYear}–${endYear}.`);
    const r = await fetchLausSeries(rc.geo, { startYear, endYear, log });
    if (!r.ok) { series[rc.geo.name] = { available: false, reason: r.reason }; continue; }
    series[rc.geo.name] = r.points.map((p) => ({
      year: p.year,
      grounding_id: ground({ label: `${rc.geo.name} — unemployment rate (${p.year})`, value: p.value, unit: "%", source: "bls", source_name: `US BLS LAUS, annual average ${p.year}`, source_url: "https://www.bls.gov/lau/", as_of: String(p.year), sourced: true }),
      value: p.value,
    }));
  }
  return { metric: "unemployment_rate", unit: "%", series, note: "Annual-average unemployment (BLS LAUS). Cite each point via its grounding_id; render ONE line chart, tagging each point with series = the county name (one line per county)." };
}

// qcew_timeseries: one NAICS sector's metric over years, per county.
async function qcewTimeseries(args, { ground, log }) {
  const endYear = Number.isInteger(args.end_year) ? args.end_year : 2023;
  const startYear = Number.isInteger(args.start_year) ? args.start_year : endYear - 5;
  const names = args.counties?.length ? args.counties : ["Liberty"];
  const naics = args.naics_code || "10";
  const own = args.ownership || (naics === "10" ? "0" : "5");
  const measure = args.measure || "employment";
  const unit = { employment: "jobs", avg_weekly_wage: "$", avg_annual_pay: "$", establishments: "establishments" }[measure] || "";
  const series = {};
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) { series[name] = { available: false, reason: rc.reason }; continue; }
    log?.step(`Fetching QCEW ${measure} series for ${rc.geo.name}, NAICS ${naics} (own ${own}), ${startYear}–${endYear}.`);
    const r = await fetchQcewSectorSeries(rc.geo, { industryCode: naics, ownCode: own, measure, startYear, endYear, log });
    if (!r.ok) { series[rc.geo.name] = { available: false, reason: `No QCEW ${measure} for NAICS ${naics} in ${rc.geo.name}.` }; continue; }
    series[rc.geo.name] = r.points.map((p) => ({
      year: p.year,
      grounding_id: ground({ label: `${rc.geo.name} — ${r.title} ${measure.replace(/_/g, " ")} (${p.year})`, value: p.value, unit, source: "bls", source_name: `US BLS QCEW ${p.year} (NAICS ${naics}, ownership ${own})`, source_url: "https://www.bls.gov/cew/", as_of: String(p.year), sourced: true }),
      value: p.value,
    }));
  }
  return { naics_code: naics, measure, series, note: "QCEW sector trend. Cite each point via its grounding_id; render a line chart; name the sector, ownership, and measure." };
}

// get_electricity_price: EIA state-level retail electricity price by sector.
async function electricityPrice(args, { ground, log }) {
  const state = String(args.state || "GA").toUpperCase();
  const sector = args.sector || "industrial";
  // Default to the current year (not a hardcoded year that silently goes stale):
  // EIA returns whatever it has up to this, so the agent always sees the latest
  // published year. Was hardcoded 2024, which hid the newer 2025 figure.
  const endYear = Number.isInteger(args.end_year) ? args.end_year : new Date().getFullYear();
  const startYear = Number.isInteger(args.start_year) ? args.start_year : endYear - 4;
  const r = await fetchElectricityPrice(state, { sector, startYear, endYear, log });
  if (!r.ok) return { error: r.reason };
  const points = r.points.map((p) => ({
    year: p.year,
    value: p.value,
    grounding_id: ground({ label: `${r.stateName} — ${r.sectorName} electricity price (${p.year})`, value: p.value, unit: "cents/kWh", source: "eia", source_name: `US EIA, ${r.sectorName} retail electricity price, ${r.stateName}, ${p.year}`, source_url: "https://www.eia.gov/electricity/", as_of: String(p.year), sourced: true }),
  }));
  log?.ok(`  EIA ${r.stateName} ${r.sectorName} electricity: ${points.length} year-point(s).`);
  return { state: r.stateName, sector: r.sectorName, unit: "cents/kWh", points, note: "EIA STATE-LEVEL electricity price (cents/kWh). For a Liberty County question, state explicitly that this is the Georgia rate. Cite via grounding_id; use the latest year for a single value, or plot the points as a line for a trend." };
}

// get_fair_market_rent: HUD FMR by bedroom size for a county's FMR area.
async function fairMarketRent(args, { ground, log }) {
  const names = args.counties?.length ? args.counties : ["Liberty"];
  const out = [];
  for (const name of names) {
    const rc = await resolveCounty(name, { log });
    if (!rc.ok) { out.push({ county: name, available: false, reason: rc.reason }); continue; }
    const r = await fetchFmr(rc.geo, { year: args.year, log });
    if (!r.ok) { out.push({ county: rc.geo.name, available: false, reason: r.reason }); continue; }
    const mk = (label, value) =>
      value == null
        ? null
        : ground({ label: `${rc.geo.name} — HUD Fair Market Rent, ${label} (FY${r.year})`, value, unit: "$", source: "hud", source_name: `US HUD Fair Market Rents FY${r.year} (${r.area})`, source_url: "https://www.huduser.gov/portal/datasets/fmr.html", as_of: `FY${r.year}`, sourced: true });
    out.push({
      county: rc.geo.name,
      fmr_area: r.area,
      year: r.year,
      percentile: r.percentile,
      rents: {
        efficiency: { value: r.rents.efficiency, grounding_id: mk("efficiency", r.rents.efficiency) },
        one_bedroom: { value: r.rents.one_bedroom, grounding_id: mk("1-bedroom", r.rents.one_bedroom) },
        two_bedroom: { value: r.rents.two_bedroom, grounding_id: mk("2-bedroom", r.rents.two_bedroom) },
        three_bedroom: { value: r.rents.three_bedroom, grounding_id: mk("3-bedroom", r.rents.three_bedroom) },
        four_bedroom: { value: r.rents.four_bedroom, grounding_id: mk("4-bedroom", r.rents.four_bedroom) },
      },
    });
    log?.ok(`  ${rc.geo.name}: HUD FMR FY${r.year} (${r.area}) grounded.`);
  }
  return { results: out, note: "HUD Fair Market Rent by bedroom size (a HUD assistance standard, ≈40th percentile — NOT Census median gross rent). Cite via grounding_id; name it 'HUD Fair Market Rent' and the fiscal year." };
}

// Dispatch a tool call. Returns a Claude-facing result object (engine stringifies it).
export async function executeTool(name, args, ctx) {
  try {
    if (name === "find_nearby_counties") return await findNearbyCounties(args, ctx);
    if (name === "unemployment_timeseries") return await unemploymentTimeseries(args, ctx);
    if (name === "qcew_timeseries") return await qcewTimeseries(args, ctx);
    if (name === "get_electricity_price") return await electricityPrice(args, ctx);
    if (name === "get_fair_market_rent") return await fairMarketRent(args, ctx);
    if (name === "census_search") return await censusSearch(args, ctx);
    if (name === "census_fetch") return await censusFetch(args, ctx);
    if (name === "census_timeseries") return await censusTimeseries(args, ctx);
    if (name === "qcew_industry_data") return await qcewIndustryData(args, ctx);
    if (name === "bea_search") return await beaSearch(args, ctx);
    if (name === "bea_fetch") return await beaFetch(args, ctx);
    if (name === "get_economic_indicator") return await getEconomicIndicator(args, ctx);
    if (name === "get_lcda_fact") return getLcdaFact(args, ctx);
    if (name === "get_esri_area_data") return getEsriAreaData(args, ctx);
    if (name === "search_lcda_site") return searchLcdaSite(args, ctx);
    if (name === "geocode") return await geocodeTool(args, ctx);
    return { error: `Unknown tool "${name}".` };
  } catch (e) {
    ctx.log?.error(`Tool ${name} threw: ${e.message}`);
    return { error: `Tool ${name} failed: ${e.message}` };
  }
}
