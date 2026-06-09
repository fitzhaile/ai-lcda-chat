// Parsers for the economic-indicator pages.
//
// IMPORTANT: the figures on these pages are stated WITHOUT a cited source or
// year, so every indicator here is flagged `sourced: false` with a plain-English
// note. The app must treat these as the LCDA's own marketing figures and prefer
// or cross-check an authoritative external source (Census/BEA/BLS) at answer time.

import { extractMainText } from "../lib/html.mjs";
import { parseNumber } from "../lib/parse-values.mjs";

function pct(raw) {
  return { raw, value: parseNumber(raw), unit: "%" };
}
function money(raw) {
  return { raw, value: parseNumber(raw), unit: "$" };
}

// label-then-value: "Liberty County Overall" / "79.5%"
const COL_METRICS = [
  ["Liberty County Overall", "cost_of_living_overall", "Cost of living index — overall"],
  ["Liberty County Groceries", "cost_of_living_groceries", "Cost of living index — groceries"],
  ["Liberty County Health Care", "cost_of_living_health_care", "Cost of living index — health care"],
  ["Liberty County Housing", "cost_of_living_housing", "Cost of living index — housing"],
  ["Liberty County Utilities", "cost_of_living_utilities", "Cost of living index — utilities"],
  ["Liberty County Transportation", "cost_of_living_transportation", "Cost of living index — transportation"],
];

// header / value / "Liberty County"
const MONEY_METRICS = [
  ["Median Home Cost", "median_home_cost", "Median home cost", "Housing"],
  ["Gross Domestic Product", "gross_domestic_product", "Gross domestic product", "Economy"],
  ["Median Household", "median_household_income", "Median household income", "Income"],
  ["Per Capital Income", "per_capita_income", "Per capita income", "Income"],
];

export function parseCostOfLiving($, { provenance }) {
  const lines = extractMainText($)
    .split("\n")
    .map((l) => l.trim());
  const find = (label) => lines.findIndex((l) => l.toLowerCase() === label.toLowerCase());

  const prov = {
    ...provenance,
    sourced: false,
    note: "Stated on the LCDA website without a cited source or year.",
  };
  const indicators = [];

  for (const [label, key, display] of COL_METRICS) {
    const i = find(label);
    if (i >= 0 && lines[i + 1] && /%/.test(lines[i + 1])) {
      indicators.push({
        key,
        label: display,
        category: "Cost of living",
        measure: pct(lines[i + 1]),
        provenance: prov,
      });
    }
  }

  for (const [label, key, display, category] of MONEY_METRICS) {
    const i = find(label);
    // Confirm the value we grab is the one labeled "Liberty County" (not GA/US).
    if (
      i >= 0 &&
      lines[i + 1] &&
      /\$/.test(lines[i + 1]) &&
      (lines[i + 2] || "").toLowerCase() === "liberty county"
    ) {
      indicators.push({
        key,
        label: display,
        category,
        measure: money(lines[i + 1]),
        provenance: prov,
      });
    }
  }

  return indicators;
}

export function parseMilitary($, { provenance }) {
  const text = extractMainText($);
  const prov = {
    ...provenance,
    sourced: false,
    note: "Stated on the LCDA website as a range, without a cited source or year.",
  };
  const indicators = [];

  const personnel = text.match(/([\d,]+\s*[–—-]\s*[\d,]+)\s*serve at Fort Stewart/i);
  if (personnel) {
    indicators.push({
      key: "fort_stewart_personnel",
      label: "Personnel serving at Fort Stewart",
      category: "Military / workforce",
      measure: { raw: personnel[1].replace(/\s+/g, " ").trim(), value: null, unit: "people" },
      provenance: prov,
    });
  }
  const sep = text.match(/([\d,]+\s*[–—-]\s*[\d,]+)\s*soldiers exit/i);
  if (sep) {
    indicators.push({
      key: "annual_military_separations",
      label: "Soldiers separating from Fort Stewart per year",
      category: "Military / workforce",
      measure: { raw: sep[1].replace(/\s+/g, " ").trim(), value: null, unit: "people/year" },
      provenance: prov,
    });
  }
  return indicators;
}
