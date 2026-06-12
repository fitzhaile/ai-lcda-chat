// Static design preview of the FULL chat experience (sidebar + conversation +
// composer) with a sample answer. Interactivity is wired in ChatApp after the
// design is approved; this page exists to review the look in context.
//
// DATA RULE (CLAUDE.md "No fabricated data"): every figure below is REAL and
// regenerable — employer headcounts / counts / cost-of-living from
// data/dataset/dataset.json; unemployment = BLS LAUS annual averages
// (lib/sources/bls.mjs fetchLausSeries, Liberty County); county incomes = ACS
// 5-year 2023 B19013_001E fetched live (lib/sources/census-catalog.mjs).
// Verified 2026-06-11. If a value here can't be reproduced from those sources,
// treat it as a defect. (This page once carried invented county incomes under
// a Census label — that class of error is banned.)
import AnswerView from "@/components/AnswerView";

function claimsFrom(prefix: string, items: [string, number, string?][]) {
  return items.map((it, i) => ({
    id: `${prefix}${i + 1}`,
    label: it[0],
    value: it[1],
    unit: it[2],
    grounding_id: `g_${prefix}${i + 1}`,
  }));
}

const employers: [string, number, string?][] = [
  ["SNF Holding", 1700, "employees"],
  ["TARGET", 832, "employees"],
  ["Hanwha Aerospace", 296, "employees"],
  ["Seohan Auto Georgia", 188, "employees"],
  ["Hugo Boss", 178, "employees"],
  ["Western Power Sports", 90, "employees"],
  ["Balta Home USA", 90, "employees"],
  ["Westin Furniture", 80, "employees"],
];
// BLS LAUS annual-average unemployment, Liberty County (fetchLausSeries, 2026-06-11).
const unemployment: [string, number, string?][] = [
  ["2019", 4.4, "%"],
  ["2020", 6.8, "%"],
  ["2021", 4.4, "%"],
  ["2022", 3.8, "%"],
  ["2023", 3.8, "%"],
  ["2024", 3.9, "%"],
  ["2025", 3.9, "%"],
];

const empClaims = claimsFrom("e", employers);
const unClaims = claimsFrom("u", unemployment);
const summaryClaims = [
  { id: "s1", label: "major employers", value: 18, unit: undefined as string | undefined }, // dataset.employers count
  { id: "s2", label: "jobs", value: 3856, unit: "jobs" }, // sum of dataset employer headcounts
  { id: "s3", label: "unemployment rate", value: 3.9, unit: "%" }, // LAUS 2025 annual average
  { id: "s4", label: "housing cost index", value: 51.1, unit: "%" }, // dataset cost-of-living indicator
];

const sampleResult = {
  verified: true,
  data_availability: "ok",
  sources_used: ["census", "bls", "lcda-internal"],
  grounding: [
    { value: 1, source: "bls", source_name: "U.S. BLS · Local Area Unemployment Statistics (annual averages)", as_of: "2025", sourced: true },
    { value: 1, source: "census", source_name: "US Census Bureau · ACS 5-year", as_of: "2023", sourced: true },
    { value: 1, source: "lcda-internal", source_name: "LCDA (comegrow.global)", sourced: false },
  ],
  answer: {
    summary:
      "Liberty County is home to {{s1}} major employers supporting roughly {{s2}}. Unemployment stands at {{s3}} — down from its {{u2}} pandemic peak — and the cost of living runs well under the U.S. baseline, with housing in particular at {{s4}} of the national index.",
    claims: [...summaryClaims, ...empClaims, ...unClaims],
    data_gaps: [],
    blocks: [
      {
        type: "chart",
        chart_type: "bar",
        title: "Largest employers by headcount",
        source_note: "Source: LCDA major-industries roster (comegrow.global). Headcounts stated without a cited year.",
        points: empClaims.map((c) => ({ label: c.label, claim_id: c.id })),
      },
      {
        type: "callout",
        variant: "warning",
        text:
          "The income and GDP figures published on LCDA's website run roughly 14–18% below the latest authoritative Census and BEA estimates — so the agency figures are treated as dated secondaries and the authoritative ones lead here.",
      },
    ],
  },
};

// Median household income, ACS 5-year 2023 (B19013_001E) — fetched live 2026-06-11.
const counties: [string, number, string?][] = [
  ["Bryan County", 94234, "$"],
  ["Chatham County", 69575, "$"],
  ["Long County", 64747, "$"],
  ["Liberty County", 59013, "$"],
  ["Tattnall County", 52351, "$"],
];
const countyClaims = claimsFrom("w", counties);

const sampleResult2 = {
  verified: true,
  data_availability: "ok",
  sources_used: ["census"],
  grounding: [{ value: 1, source: "census", source_name: "US Census Bureau · ACS 5-year", as_of: "2023", sourced: true }],
  answer: {
    summary:
      "Liberty County’s median household income of {{w4}} is fourth among these five neighbors — below suburban Bryan County ({{w1}}), Chatham/Savannah ({{w2}}), and Long ({{w3}}), and above Tattnall ({{w5}}).",
    claims: countyClaims,
    data_gaps: [],
    blocks: [
      {
        type: "chart",
        chart_type: "bar",
        title: "Median household income — Liberty vs. neighboring counties",
        source_note: "Source: US Census Bureau, ACS 5-year (2023).",
        points: countyClaims.map((c) => ({ label: c.label, claim_id: c.id })),
      },
    ],
  },
};

const sampleChats = [
  "Workforce & economy overview",
  "Industrial parks near the Port of Savannah",
  "Wages vs. surrounding counties",
  "Demographic profile of Liberty County",
  "Available sites near Fort Stewart",
];

export default function Preview() {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar__brand">
          <div className="sidebar__mark">L</div>
          <div>
            <div className="sidebar__brand-name">LCDA AI</div>
            <div className="sidebar__brand-sub">Liberty County · GA</div>
          </div>
        </div>
        <button className="sidebar__new">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M8 3v10M3 8h10" />
          </svg>
          New chat
        </button>
        <div className="sidebar__section">Recent</div>
        <div className="sidebar__list">
          {sampleChats.map((c, i) => (
            <button key={i} className={`sidebar__item${i === 0 ? " sidebar__item--active" : ""}`}>
              {c}
            </button>
          ))}
        </div>
        <div className="sidebar__foot">
          <span className="freshness">Dataset · refreshed Jun 2026</span>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="topbar__btn" aria-label="Open menu">
            <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M3 5h12M3 9h12M3 13h12" />
            </svg>
          </button>
          <div className="sidebar__mark" style={{ width: 28, height: 28, fontSize: 14 }}>L</div>
          <span className="topbar__name">LCDA AI</span>
          <span className="topbar__spacer" />
          <button className="topbar__btn" aria-label="New chat">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="M8 3v10M3 8h10" />
            </svg>
          </button>
        </header>
        <div className="conversation">
          <div className="conversation__inner">
            <div className="msg msg--user">
              <div className="bubble">How does Liberty County’s workforce and economy look?</div>
            </div>
            <div className="msg" style={{ marginTop: 26 }}>
              <AnswerView result={sampleResult} />
            </div>

            <div className="msg msg--user" style={{ marginTop: 30 }}>
              <div className="bubble">How does that compare to the surrounding counties?</div>
            </div>
            <div className="msg" style={{ marginTop: 26 }}>
              <AnswerView result={sampleResult2} />
            </div>
          </div>
        </div>

        <div className="composer">
          <div className="composer__inner">
            <div className="composer__box">
              <textarea
                className="composer__input"
                rows={1}
                placeholder="Ask about Liberty County — employers, wages, sites, demographics…"
                defaultValue=""
              />
              <button className="composer__send" aria-label="Send">
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10 16V4M5 9l5-5 5 5" />
                </svg>
              </button>
            </div>
            <div className="composer__note">Answers are verified against source data before they’re shown.</div>
          </div>
        </div>
      </div>
    </div>
  );
}
