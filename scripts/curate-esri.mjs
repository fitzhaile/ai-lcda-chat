// Curate the raw ESRI GeoEnrichment pull into a tiered, clearly-labeled dataset for
// the agent. The exposed Tier-2 set = ESRI current-year (2025) estimates and 2030
// forecasts from an allowlist of EDO-relevant demographic/economic collections.
//
// Why an allowlist by collection (using the authoritative data-collection dictionary,
// NOT the per-variable collection tag, which is unreliable for shared variables):
//   - It cleanly EXCLUDES the proprietary Tier-3 models (Market Potential, Tapestry,
//     consumer spending, psychographics, media) — they're simply not in the allowlist.
//   - It cleanly EXCLUDES ACS-passthrough topics (commute, veterans, language, health
//     insurance, etc.) — those have no _CY estimate vars and belong to live Census (Tier-1).
//
// The full raw pull stays in data/dataset/sources/esri/ as provenance. Nothing here is
// wired into the agent yet.
//
//   Output: data/dataset/esri-area-data.json   (curated: geography -> topic -> vars)
//   Run:    node scripts/curate-esri.mjs
import { readFileSync, writeFileSync, readdirSync } from "node:fs";

const SRC = "data/dataset/sources/esri";
const OUT = "data/dataset/esri-area-data.json";
const log = (m) => console.log(m);

// EDO-relevant ESRI estimate collections -> topic group. (Order matters: first match
// assigns a variable's topic.)
const TIER2 = {
  KeyUSFacts: "key_facts",
  populationtotals: "population_age", population: "population_age", Age: "population_age",
  Generations: "population_age", DaytimePopulation: "population_age", AgeDependency: "population_age",
  RaceAndEthnicity: "race_ethnicity", raceandhispanicorigin: "race_ethnicity", hispanicorigin: "race_ethnicity",
  maritalstatustotals: "marital_status",
  households: "households", householdtotals: "households", householdsbysize: "households", HistoricalHouseholds: "households",
  householdincome: "income", HouseholdsByIncome: "income",
  disposableincome: "income_wealth", networth: "income_wealth", Wealth: "income_wealth",
  housing: "housing", housingunittotals: "housing", homevalue: "housing", OwnerRenter: "housing",
  vacant: "housing", housingbysize: "housing", HistoricalHousing: "housing",
  educationalattainment: "education", education: "education",
  EmploymentUnemployment: "labor_force", classofworker: "labor_force",
  occupation: "occupation",
  industry: "industry", industrybynaicscode: "industry", employees: "industry", businesses: "industry",
  HistoricalPopulation: "population_age",
};
// Guaranteed core (in case a key var sits in a non-allowlisted collection in the dict).
const CORE = [
  ["population_age", /^(TOTPOP_CY|TOTPOP_FY|DPOP_CY|DPOPWRK_CY|DPOPRES_CY|MEDAGE_CY|MEDAGE_FY|MALES_CY|FEMALES_CY|POP\d+_CY|POPGRWCYFY)$/],
  ["households", /^(TOTHH_CY|TOTHH_FY|HHGRWCYFY|AVGHHSZ_CY)$/],
  ["income", /^(MEDHINC_CY|MEDHINC_FY|AVGHINC_CY|PCI_CY|MHIGRWCYFY|HINC\d+_CY)$/],
  ["income_wealth", /^(MEDNW_CY|AVGNW_CY|MEDDI_CY|AVGDI_CY)$/],
  ["housing", /^(TOTHU_CY|OWNER_CY|RENTER_CY|VACANT_CY|MEDVAL_CY|AVGVAL_CY|VAL\d+\w*_CY)$/],
  ["education", /^(NOHS_CY|SOMEHS_CY|HSGRAD_CY|GED_CY|SMCOLL_CY|ASSCDEG_CY|BACHDEG_CY|GRADDEG_CY|EDUCBASECY)$/],
  ["labor_force", /^(CIVLBFR_CY|EMP_CY|UNEMP_CY|UNEMPRT_CY)$/],
  ["occupation", /^OCC[A-Z]+_CY$/],
  ["industry", /^IND[A-Z]+_CY$/],
  ["race_ethnicity", /^(WHITE|BLACK|HISPPOP|ASIAN|AMERIND|PACIFIC|OTHRACE|RACE2UP)_(CY|FY)$/],
];
const TIER3_SUMMARY = /^(TOP[1-5]CODE|TOP[1-5]NAME)$/;
const isEstimate = (code) => /(_CY|_FY|CYFY)$/.test(code);
const sourceOf = (code) => (/_FY$/.test(code) ? "ESRI 2030 forecast" : /CYFY$/.test(code) ? "ESRI 2025–2030 growth" : "ESRI 2025 estimate");
// Trim over-granular sub-distributions; keep standard brackets + summary stats.
function keepCode(code, topic) {
  if (topic === "income" && /^INC\d/.test(code)) return false; // drop fine income brackets (keep HINC*)
  if (topic === "income_wealth" && !/^(MEDNW|AVGNW|MEDDI|AVGDI)/.test(code)) return false; // wealth: summary only
  if (topic === "housing" && /^HVL/.test(code)) return false; // drop fine home-value brackets (keep VAL*)
  return true;
}

// Build authoritative code->topic from the dictionary allowlist.
const dc = JSON.parse(readFileSync(`${SRC}/datacollections-us.json`, "utf8"));
const codeTopic = new Map();
for (const c of dc.DataCollections || []) {
  const topic = TIER2[c.dataCollectionID];
  if (!topic) continue;
  for (const v of c.data || []) {
    const code = v.id;
    if (code && isEstimate(code) && !/^MP\d/.test(code) && !codeTopic.has(code)) codeTopic.set(code, topic);
  }
}
const applyCore = (code) => { for (const [t, rx] of CORE) if (rx.test(code)) return t; return null; };

const files = readdirSync(SRC).filter((f) => f.endsWith(".json") && !f.startsWith("_") && f !== "datacollections-us.json");
const geographies = [];
const catalog = {}; // topic -> Map(code->alias)

for (const f of files) {
  const j = JSON.parse(readFileSync(`${SRC}/${f}`, "utf8"));
  const topics = {}; const tier3 = [];
  for (const v of j.values) {
    let topic = codeTopic.get(v.code) || applyCore(v.code);
    if (topic && keepCode(v.code, topic)) {
      (topics[topic] = topics[topic] || []).push({ code: v.code, label: v.alias, value: v.value, source: sourceOf(v.code) });
      (catalog[topic] = catalog[topic] || new Map()).set(v.code, v.alias);
    } else if (TIER3_SUMMARY.test(v.code)) {
      tier3.push({ code: v.code, label: v.alias, value: v.value, source: "ESRI Tapestry segmentation (model)", note: "Directional lifestyle model — not measured." });
    }
  }
  const n = Object.values(topics).reduce((s, a) => s + a.length, 0);
  geographies.push({ name: j.geography.name, slug: j.geography.slug, level: j.geography.level, retrieved: j.retrieved, tier2_count: n, tier2: topics, tier3_summary: tier3 });
}

const out = {
  meta: {
    source: "ESRI GeoEnrichment via the LCDA giswebtechguru org (credits = giswebtechguru's, not LCDA's).",
    built: new Date().toISOString().slice(0, 10),
    reliability:
      "Tier 2 (here) = ESRI 2025 current-year estimates & 2030 forecasts of demographics/income/housing/education/labor — modeled but grounded; LCDA-published via vendor, sourced=false. Tier 3 = proprietary Tapestry/Market-Potential models (Tapestry summary only here, flagged directional). Tier 1 (Census/ACS-passthrough) intentionally excluded — use live Census tools.",
    geographies: geographies.length,
    full_raw_provenance: "data/dataset/sources/esri/<geo>.json",
  },
  geographies,
};
writeFileSync(OUT, JSON.stringify(out, null, 2));

const perGeo = geographies[0]?.tier2_count || 0;
log(`Wrote ${OUT}: ${geographies.length} geographies, ${perGeo} Tier-2 vars each (${perGeo * geographies.length} total).`);
log(`\n=== Tier-2 topics (exposed, ESRI estimates) ===`);
let total = 0;
for (const [t, m] of Object.entries(catalog)) { total += m.size; log(`  ${t.padEnd(16)} ${m.size}`); }
log(`  ${"TOTAL".padEnd(16)} ${total} variables/geography`);
// sanity checks — the curated output is already written above, so a missing liberty-county
// should SKIP the check with a plain message, not crash with a raw TypeError on g.tier2.
const g = geographies.find((x) => x.slug === "liberty-county");
if (!g) {
  log(`\nsanity: liberty-county not in the catalog — skipping the sanity check (curated output was still written above).`);
} else {
  const has = (c) => Object.values(g.tier2).flat().find((v) => v.code === c);
  log(`\nsanity (Liberty County): MEDHINC_CY=${has("MEDHINC_CY")?.value}, OCCMGMT_CY=${has("OCCMGMT_CY")?.value}, INDMANU_CY=${has("INDMANU_CY")?.value}, HINC50_CY=${has("HINC50_CY")?.value}, VAL200K_CY=${has("VAL200K_CY")?.value}`);
}
