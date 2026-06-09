// TRANSITIONAL metric catalog — only the two non-Census indicators still on the
// hand-mapped resolver path: GDP (BEA) and the unemployment rate (BLS), each with
// FRED as last-resort fallback (tried left-to-right). The resolver falls through
// on failure, so FRED sits last per the spec.
//
// Every Census/ACS metric — income, housing, population, education, poverty, age,
// commute, … — is now DISCOVERED at query time from Census's own variable catalog
// (lib/sources/census-catalog.mjs), not enumerated here. These last two will
// likewise move to BEA/BLS catalog discovery (see the BLS/BEA generalization
// tasks), at which point this object goes away entirely.
export const METRICS = {
  gdp: { label: "Gross domestic product", unit: "$", category: "Economy", sources: ["bea", "fred"] },
  unemployment_rate: { label: "Unemployment rate", unit: "%", category: "Workforce", sources: ["bls", "fred"] },
};

// Map an internal LCDA indicator key -> the canonical external metric key, so the
// resolver can cross-check the (uncited) LCDA figure against the authoritative
// source. Only GDP remains here; the income/home cross-checks moved to the Census
// catalog path.
export const INTERNAL_TO_METRIC = {
  gross_domestic_product: "gdp",
};
