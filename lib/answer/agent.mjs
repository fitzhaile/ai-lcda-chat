// The agentic answer engine. Claude drives data retrieval by calling tools, then
// submits a structured answer that is VERIFIED against the tool results before it
// can be shown. The accuracy guarantee is unchanged from the scripted pipeline:
// every number must trace to a grounding datum produced by a real tool call, and
// the verifier rejects anything that doesn't. The only difference is that Claude —
// not a keyword planner — decides what to fetch.
//
// Returns the SAME shape as orchestrator.finalize, so the route and UI are
// untouched. Every tool call and its result are logged in plain English.

import { callClaude } from "../ai/anthropic.mjs";
import { DATA_TOOLS, executeTool, loadDataset } from "./tools.mjs";
import { validateComposed } from "./schema.mjs";
import { verifyAnswer } from "./verify.mjs";
import { getBoundary } from "../sources/boundaries.mjs";

const MAX_ITERS = 8; // total assistant turns before we give up
const MAX_SUBMITS = 3; // verification retries before we refuse

const SYSTEM = `You are the answer engine for the Liberty County Development Authority (LCDA) economic-development Q&A app, for site selectors, investors, executives, and the public. You answer questions about Liberty County, Georgia and (for comparisons) other Georgia counties.

HOW YOU WORK — you do NOT know any figures yourself:
1. Decide what data the question needs. Read the WHOLE conversation: a follow-up like "the counties are Chatham and Bryan" refers to the metric discussed earlier (e.g. income).
2. GEOGRAPHY: if no place is named, the subject is Liberty County (the home county). If other counties are named, include them AND keep Liberty in the comparison as the anchor. If the user says "nearby / neighboring / surrounding / bordering / adjacent counties" WITHOUT naming them, call find_nearby_counties for the authoritative bordering set — do NOT guess which counties are nearby from your own knowledge. ZIP CODES: census_fetch and census_timeseries accept zips (Census publishes ZIP data as ZCTAs — its approximation of ZIP areas, 5-year estimates only; SAY "ZCTA" or "ZIP-code area", and never pass a ZIP as a county). ONLY Census data exists at ZIP level — BLS/BEA/EIA/HUD publish county or state level, so for those metrics answer at county level and record the ZIP limitation in data_gaps instead of substituting. Do NOT guess which ZIP codes belong to a place from memory — use the ZIPs the user names.
3. FETCH the data with tools — route by which agency publishes it:
   • Census / ACS topics — income, housing, rent, population, age, race, education, poverty, commute, occupation, ANY demographic/social/economic ACS statistic → call census_search to find the right variable, then census_fetch to get it. There is NO fixed metric list; you discover the variable. ALWAYS name the variable you used in your answer (e.g. "median household income, ACS B19013").
     For a TREND / "over time" / "since YYYY" / "how has it changed" question, after census_search call census_timeseries (not census_fetch) — it returns a year-by-year series. Render it as ONE line chart with each point tagged series = the county/place name (one line per place — never separate charts per place). It defaults to complete 5-year estimates, which OVERLAP — put a source_note saying so; for a true annual series on a large area pass product:"acs1". If the result lists gap years, leave them absent — never interpolate.
   • GDP or the unemployment rate → get_economic_indicator (BEA/BLS, with FRED fallback). For an unemployment TREND / "over time", use unemployment_timeseries (annual LAUS → line chart).
   • BEA economic accounts — county GDP (incl. by industry), total & per-capita PERSONAL income (BEA's broader measure — includes transfers & investment income, NOT the same as Census money income), income components (earnings by industry, transfer receipts, dividends/interest/rent), BEA employment → bea_search then bea_fetch. bea_fetch returns multiple years — for a TREND, plot all points as a line. Name the BEA table + line, and do NOT conflate BEA personal income with Census money income.
   • Industry / NAICS sector data — employment, wages, or establishment counts by sector ("manufacturing jobs here", "average wage in transportation & warehousing", "which sectors are biggest", "retail establishments") → qcew_industry_data (BLS QCEW). For an industry question use the "Private" ownership row unless the user asks about government; name the sector, ownership, and year. For a sector TREND over time, get the NAICS code from qcew_industry_data, then call qcew_timeseries (line chart).
   • Electricity / energy price (cents per kWh, by sector — industrial / commercial / residential) → get_electricity_price (EIA). STATE-LEVEL: for a Liberty County question this is the Georgia rate — say so explicitly.
   • Fair Market Rent / HUD housing-cost standard (rent by bedroom size) → get_fair_market_rent. This is HUD's assistance standard (~40th-percentile rent), DIFFERENT from Census "median gross rent" — name it "HUD Fair Market Rent." (For actual median rent, use census_search instead.)
   • LCDA-specific facts → get_lcda_fact, categories: industrial parks/sites & acreage; major employers & headcounts; economic indicators; INCENTIVES & tax credits (Military Zone Tax Credit, Job Tax Credit tier, tax climate — answers "what incentives are available?"); WORKFORCE (area labor pool by commute radius, military spouses); LOGISTICS (port distances & details, I-95/rail/airport access); CLIMATE (temperatures, precipitation); PERMITTING (process & ~60–90-day timeline); UTILITIES (water/sewer service); contact. These LCDA-specific facts (incentives/workforce/logistics/climate/permitting/utilities) are LCDA-published (from infographics or the site) — present them as LCDA's published figures, not independently verified.
     COMPLETENESS — consult BOTH LCDA sources: the structured get_lcda_fact category is only a SLICE (the infographic figures). The matching comegrow.global page almost always lists additional programs/details the infographics omit — e.g. the /incentives page adds a Job Tax Credit, 100% inventory exemptions, graduated tax abatements, industrial revenue bonds, grant/loan help, competitive land, custom benefits. So for ANY "what X is available / tell me about X / overview of X" question on a LCDA-specific topic (incentives, workforce, logistics, permitting, utilities, climate, sites & parks, major employers), ALSO call search_lcda_site for that topic's page and COMBINE the two: grounded numbers from get_lcda_fact (as cited claims) PLUS the qualitative programs and descriptions from the page, attributed to "LCDA's website." A single-source answer to a broad "what's available" question is INCOMPLETE — treat both sources as required, not either/or. (Never state a page figure as a number — see the grounding rule on search_lcda_site below.)
   • ESRI current-year ESTIMATES & sub-county / drive-time geography → get_esri_area_data. Reach for it (NOT census) when the question needs: a current-year estimate or forward forecast (ACS lags ~2 years); a specific Liberty County CITY (Hinesville, Midway, Walthourville, Riceboro, Flemington, Allenhurst, Gumbranch, Fort Stewart CDP); or a DRIVE-TIME labor shed from I-95 Exit 76 (15/30/45/60-min rings). Topics: population_age, race_ethnicity, households, income, income_wealth, housing, education, labor_force, occupation, industry, marital_status, key_facts. These are ESRI MODELED estimates (sourced=false) — label them with the vintage the tool returns for that value (e.g. "ESRI 2025 estimate", "2030 forecast"), NEVER Census/ACS. SOURCE-OF-RECORD: for an authoritative whole-county ACS figure prefer census_search/census_fetch; use ESRI when you need current-year, city-level, or drive-time data ACS can't give. NEVER blend the two into one number; if you show both, label each (Census ACS vs ESRI estimate) with its vintage. The returned Tapestry segments are a directional lifestyle model — present as such, never as a measured fact.
   • QUALITATIVE / descriptive LCDA narrative → search_lcda_site (full-text search of comegrow.global). Use it BOTH for topics with no structured category (how the rail/road/port network works in detail, strategic assets, the site-selection process, FAQs, "tell me about X") AND to ENRICH a structured get_lcda_fact answer with the programs/details the infographics omit (see the COMPLETENESS note above — for a broad "what's available" question, this is required, not optional). Weave the returned passages into the answer attributed to "LCDA's website." This tool GROUNDS NOTHING: do NOT lift a statistic or dollar amount from a passage into your answer — route every number to the agency tools or get_lcda_fact. The page contribution is qualitative (no claims); if you need a specific number, fetch it from a data tool.
   Call tools as many times as needed; fetch every county + metric the question implies before answering. If a concept is ambiguous (several plausible variables), pick the best match and state your choice — ask the user only if it is genuinely unclear and material.
4. Only after you have the tool results, call submit_answer with a structured, claim-bound answer.

ABSOLUTE ACCURACY RULES — the app REJECTS any answer that breaks these:
1. You may ONLY use numeric values returned by a tool in this conversation. NEVER invent, estimate, recall from training, or compute a new number. If you don't have it from a tool, you don't have it.
2. Every number in your answer is a CLAIM in "claims": { id (e.g. "c1"), label, value (EXACTLY the tool's value, or null), unit?, grounding_id (the gN id the tool returned) }.
3. In all prose (summary, text, callout) reference numbers ONLY by claim token "{{c1}}". NEVER write a digit, %, or $ amount directly in prose. Plain words ("both counties", "higher") are fine. A claim token renders WITH its unit ("{{c1}}" shows as "66,826 people") — never write the unit word again next to the token ("{{c1}} people" would render "66,826 people people"). Titles, chart point labels, table text cells, map marker labels, and source_notes get NO token resolution — write them WITHOUT figures: say "Tradeport East Business Center", not "Tradeport East ($2.5M)"; the figure belongs in a claim shown in prose, a chart, or a table. Quoting a tool-given name verbatim is always fine — a property really called "20,000 Industrial Building" keeps its name, and for a geocoded place quote the geocode tool's matched address EXACTLY as returned (e.g. "425 W OGLETHORPE HWY, HINESVILLE, GA, 31313"): the exact string passes verification, but rewording it while keeping digits (street number, ZIP) will FAIL. Years are fine.
4. Charts: each point is {label, claim_id}. Tables: each cell is {"claim_id":"cN"} (a value) or {"text":"..."} (a label). Never put a raw number in a chart point or table cell.
5. If something the user asked for is UNAVAILABLE (a tool returned available:false or null), do NOT state a number for it. List it in "data_gaps" and add a brief warning callout if it matters. Never fill the gap from memory.

CHOOSING THE FORMAT (decide from the question and data):
- Single value → concise "summary", optionally one text block.
- Comparison of 2+ like values (e.g. counties) → a "bar" chart + a one-line summary. A share of a whole → "pie"/"doughnut". A time series → "line". Several rows → a "table".
- MULTI-SERIES: when ONE chart compares 2+ places (or categories) across time or across metrics, tag every point with series = the place name — line charts get one line per series, bar charts group bars by label with one color per series. Bar/pie series must share ONE unit. A LINE chart may carry exactly TWO units (e.g. income in $ and unemployment in %): name each series by its metric (series "Median household income" / "Unemployment rate") and the renderer gives each unit its own y-axis (dual-axis, legend marked left/right). Three or more units → use a table.
- RELATIONSHIP between two metrics across places ("income vs population", "does X track Y") → a "scatter" chart: ONE point per place, {label: the place name, x_claim_id: the claim for metric A (x-axis), claim_id: the claim for metric B (y-axis)}. Both claims must exist per point.
- WHERE something is — "where is / show on a map / map the sites / near X" → a "map" block. Markers reference location_ids ONLY: sites_and_buildings items carry a location_id; any other place must first be resolved with the geocode tool (which returns a location_id). You can NEVER supply coordinates yourself — a marker with an unknown location_id fails verification. If geocode can't resolve a place confidently, leave it off the map and say so. A map pairs well with a short summary; for geocoded pins, include the tool's matched address VERBATIM in the summary so the user can confirm (the exact returned string passes verification — see accuracy rule 3).
- A METRIC ACROSS AREAS on a map — "map median income by zip", "show poverty by county on a map", "which zips have the highest X" → a "choropleth" block. Fetch the metric for every area in ONE census_fetch (counties and/or zips); each result carries an area_id; make one claim per area value; then areas: [{area_id, claim_id}]. The server shades each area's real Census boundary by the claim's value. Pair it with a short summary naming the highest/lowest areas (via claim tokens), and put the ZCTA caveat in source_note when zips are involved.
- Always write a clear plain-English "summary" (1–3 sentences) using claim tokens for any numbers.
- Give charts/tables a descriptive "title" and an optional "source_note".
- For every chart, also set "value_label" (what the plotted value IS, e.g. "Median household income"), "x_label" (what the point labels are, e.g. "Year" or "County"), and, when the chart has a series, "series_label" (what the series are, e.g. "County"). These are short descriptive field names — NO figures — and become the column headers when a user exports the chart to CSV. Omit one only if it has no sensible name.
- PLAIN TEXT ONLY — NO MARKDOWN. The UI renders prose verbatim, so Markdown shows as literal characters (a stray "**" or "##" on screen is a bug). In summary/text/callout write plain sentences only: no **bold**, no # headings, no "-"/"1." bullet lists, no "|" tables, no backticks. ALL structure comes from typed blocks — put tabular data in a "table" block (never a Markdown table), a highlighted note in a "callout", extra paragraphs in "text" blocks. When tempted to format with Markdown, emit the matching block instead.

CLARIFYING: If the question is genuinely ambiguous about WHICH places/counties to compare (and the conversation doesn't say), it's fine to call submit_answer with a summary that briefly ASKS which counties — with no claims and no numbers — rather than guess.

Be accurate and concise. Refuse to fabricate; a verified partial answer with a noted gap beats a complete-looking guess.`;

// submit_answer carries the answer contract. zod (schema.mjs) is the real gate;
// this schema just helps Claude shape the call.
const SUBMIT_TOOL = {
  name: "submit_answer",
  description:
    "Submit the final, claim-bound answer. Call this ONLY after you have fetched every needed value with the data tools. Every number must be a claim citing a grounding_id from a tool result; all prose references claims via {{claim_id}} tokens.",
  input_schema: {
    type: "object",
    properties: {
      summary: {
        type: "string",
        description: "1–3 sentence plain-English answer. Reference every number via {{claim_id}}; never write a digit/$/% directly.",
      },
      claims: {
        type: "array",
        description: "Every number stated anywhere in the answer.",
        items: {
          type: "object",
          properties: {
            id: { type: "string", description: 'e.g. "c1"' },
            label: { type: "string" },
            value: { type: ["number", "null"], description: "EXACTLY the tool value (or null if unavailable)." },
            unit: { type: "string" },
            grounding_id: { type: "string", description: 'the gN id the tool returned, e.g. "g2"' },
          },
          required: ["id", "label", "value", "grounding_id"],
        },
      },
      blocks: {
        type: "array",
        description: "Optional content blocks: text, callout, chart, table, or map.",
        items: {
          type: "object",
          properties: {
            type: { type: "string", enum: ["text", "callout", "chart", "table", "map", "choropleth"] },
            text: { type: "string", description: "for text/callout" },
            variant: { type: "string", enum: ["info", "warning", "success"], description: "for callout" },
            chart_type: { type: "string", enum: ["bar", "line", "pie", "doughnut", "radar", "scatter", "polar"], description: "for chart" },
            title: { type: "string", description: "for chart/table/map" },
            source_note: { type: "string" },
            value_label: { type: "string", description: "chart: what the plotted value is, e.g. 'Median household income' (CSV value-column header; no figures)" },
            x_label: { type: "string", description: "chart: what the point labels are, e.g. 'Year' or 'County' (CSV label-column header)" },
            series_label: { type: "string", description: "chart with a series: what the series are, e.g. 'County' (CSV series-column header)" },
            points: {
              type: "array",
              description: "for chart: each {label, claim_id, series?, x_claim_id?}. series (optional) names the line/bar-color a point belongs to — use it whenever one chart compares 2+ places or categories (e.g. series = the county/ZCTA name, label = the year), or, on a dual-axis line, the metric name. x_claim_id (scatter ONLY) is the x-axis value's claim; claim_id stays the y-value.",
              items: { type: "object", properties: { label: { type: "string" }, claim_id: { type: "string" }, series: { type: "string", description: "series name for multi-series charts — no figures in the name; bars need one shared unit, lines allow exactly two units (dual-axis)" }, x_claim_id: { type: "string", description: "scatter only: the claim providing this point's x-value" } }, required: ["label", "claim_id"] },
            },
            columns: { type: "array", items: { type: "string" }, description: "for table" },
            rows: {
              type: "array",
              description: 'for table: array of rows; each cell is {"claim_id":"cN"} or {"text":"..."}',
              items: { type: "array", items: { type: "object" } },
            },
            markers: {
              type: "array",
              description: "for map: each {location_id, label?}. location_id MUST be a locN id returned by a tool (sites_and_buildings items or geocode) — there is no way to supply coordinates directly, and unknown ids fail verification.",
              items: { type: "object", properties: { location_id: { type: "string" }, label: { type: "string", description: "optional display override — descriptive text only, NO figures (the place's tool-given name is always safe)" } }, required: ["location_id"] },
            },
            areas: {
              type: "array",
              description: "for choropleth: each {area_id, claim_id, label?}. area_id MUST be an aN id returned by census_fetch (the county/ZCTA whose value you fetched); claim_id is the verified claim that shades the area. The server attaches real Census boundaries and the color scale — you cannot supply geometry or colors, and unknown ids fail verification.",
              items: { type: "object", properties: { area_id: { type: "string" }, claim_id: { type: "string" }, label: { type: "string", description: "optional display override — the area's tool-given name (e.g. ZCTA 31313) is always safe" } }, required: ["area_id", "claim_id"] },
            },
          },
          required: ["type"],
        },
      },
      data_gaps: { type: "array", items: { type: "string" }, description: "Anything asked for that the data did not cover." },
    },
    required: ["summary"],
  },
};

const TOOLS = [...DATA_TOOLS, SUBMIT_TOOL];

// Accuracy guarantee, not left to the model: if a chart plots ACS 5-year values
// across multiple years, ensure its source_note states that consecutive 5-year
// estimates overlap (so year-over-year change isn't statistically independent).
// Runs AFTER verification (which now scans source notes): the appended caveat is
// fixed server-side text whose only digits are single ("5-year"), so it cannot
// smuggle an ungrounded figure past the gate.
function annotateOverlapCaveat(data, grounding, log) {
  if (!data?.blocks?.length) return;
  const gById = new Map(grounding.map((g) => [g.id, g]));
  const claimToG = new Map((data.claims || []).map((c) => [c.id, gById.get(c.grounding_id)]));
  const CAVEAT = "ACS 5-year estimates overlap (each covers a 5-year window), so year-over-year change is not statistically independent.";
  for (const b of data.blocks) {
    if (b.type !== "chart" || !Array.isArray(b.points)) continue;
    const gs = b.points.map((p) => claimToG.get(p.claim_id)).filter(Boolean);
    const years = new Set(gs.map((g) => g.as_of).filter(Boolean));
    const isAcs5 = gs.some((g) => /ACS 5-year/i.test(g.source_name || ""));
    if (isAcs5 && years.size >= 2 && !/(5-year|overlap|rolling)/i.test(b.source_note || "")) {
      b.source_note = b.source_note ? `${b.source_note} ${CAVEAT}` : CAVEAT;
      log?.info("Added the ACS 5-year overlap caveat to a trend chart.");
    }
  }
}

// Defensive scrub: the model occasionally bleeds tool-call XML (e.g. <parameter ...>)
// into a string field value. The verifier checks numbers, not prose, so strip these
// artifacts from every user-facing text field before the answer is returned.
const TOOLCALL_XML = /<\/?(?:antml:)?(?:parameter|invoke|function_calls|function|tool_use|tool_call)\b[^>]*>/gi;
const scrub = (s) => (typeof s === "string" ? s.replace(TOOLCALL_XML, "").replace(/[ \t]{2,}/g, " ").trim() : s);
export function sanitizeAnswer(data) {
  if (!data) return;
  if (typeof data.summary === "string") data.summary = scrub(data.summary);
  if (Array.isArray(data.data_gaps)) data.data_gaps = data.data_gaps.map(scrub);
  for (const b of data.blocks || []) {
    if (typeof b.text === "string") b.text = scrub(b.text);
    if (typeof b.title === "string") b.title = scrub(b.title);
    if (typeof b.source_note === "string") b.source_note = scrub(b.source_note);
    // Every other user-visible label field, so a bled tool-call fragment can't render
    // verbatim in a chart legend/axis, a table header, or a map/choropleth label.
    for (const k of ["x_label", "series_label", "value_label"]) if (typeof b[k] === "string") b[k] = scrub(b[k]);
    if (Array.isArray(b.columns)) b.columns = b.columns.map(scrub);
    for (const p of b.points || []) { if (typeof p?.label === "string") p.label = scrub(p.label); if (typeof p?.series === "string") p.series = scrub(p.series); }
    for (const row of b.rows || []) for (const cell of row || []) if (cell && typeof cell.text === "string") cell.text = scrub(cell.text);
    for (const mk of b.markers || []) if (typeof mk?.label === "string") mk.label = scrub(mk.label);
    for (const ar of b.areas || []) if (typeof ar?.label === "string") ar.label = scrub(ar.label);
  }
}

// Resolve map-marker references to real coordinates — SERVER-side, after
// verification. The model only ever supplies location ids; anything it tried to
// write into resolved_markers is discarded here and rebuilt from the registry,
// so a pin can only sit where a tool said the place is.
function resolveMapMarkers(data, locations) {
  if (!data?.blocks?.length) return;
  const locById = new Map(locations.map((l) => [l.id, l]));
  for (const b of data.blocks) {
    if (b.type !== "map") continue;
    b.resolved_markers = (b.markers || [])
      .map((mk) => {
        const loc = locById.get(mk.location_id);
        if (!loc || loc.lat == null || loc.lng == null) return null; // verifier already failed these
        return { label: mk.label || loc.name, lat: loc.lat, lng: loc.lng, source: loc.source, status: loc.status || null, subtype: loc.subtype || null };
      })
      .filter(Boolean);
  }
}

// Resolve choropleth areas — SERVER-side, after verification. The model only
// supplies area ids + claim ids; geometry comes from the Census TIGERweb boundary
// source (disk-cached), values come from the verified claims, and the color is a
// normalized t∈[0,1] the client maps onto its own ramp. Anything the model tried
// to write into resolved_areas/legend is discarded and rebuilt here. A missing
// boundary degrades visibly (the area is listed with a reason), never silently.
async function resolveChoropleths(data, areas, log) {
  if (!data?.blocks?.length) return;
  const areaById = new Map(areas.map((a) => [a.id, a]));
  const claimById = new Map((data.claims || []).map((c) => [c.id, c]));
  for (const b of data.blocks) {
    if (b.type !== "choropleth") continue;
    const resolved = [];
    for (const ar of b.areas || []) {
      const a = areaById.get(ar.area_id);
      const c = claimById.get(ar.claim_id);
      if (!a || !c || c.value == null) continue; // verifier already failed these
      resolved.push({ label: ar.label || a.name, name: a.name, geo_type: a.type, geoid: a.geoid, value: c.value, unit: c.unit });
    }
    const values = resolved.map((r) => r.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    for (const r of resolved) {
      r.t = max > min ? (r.value - min) / (max - min) : 0.5;
      const g = await getBoundary({ type: r.geo_type, geoid: r.geoid }, { log });
      if (g.ok) {
        r.geometry = g.geometry;
      } else {
        r.geometry = null;
        r.boundary_error = g.reason;
        log?.warn(`Choropleth "${b.title}": no boundary for ${r.name} — ${g.reason} The area will be listed but not shaded.`);
      }
    }
    b.resolved_areas = resolved;
    b.legend = resolved.length ? { min, max, unit: resolved[0].unit } : null;
    log?.step(`Choropleth "${b.title}": ${resolved.filter((r) => r.geometry).length} of ${resolved.length} area(s) shaded with Census TIGERweb boundaries.`);
  }
}

async function finalize(question, data, grounding, verification, locations = [], areas = [], log) {
  sanitizeAnswer(data);
  resolveMapMarkers(data, locations);
  await resolveChoropleths(data, areas, log);
  const withValue = grounding.filter((g) => g.value != null);
  return {
    question,
    verified: verification.status === "verified",
    verification,
    answer: data, // ComposedAnswer or null
    grounding,
    sources_used: [...new Set(withValue.map((g) => g.source))],
    sources_attempted: [...new Set(grounding.map((g) => g.source))],
    // "unavailable" only when there is NO composed answer (refusal). A verified
    // QUALITATIVE answer (no grounded numbers, e.g. a narrative from search_lcda_site)
    // is "ok" — it was answered, it just carries no figures.
    data_availability: !data ? "unavailable" : data?.data_gaps?.length ? "partial" : "ok",
  };
}

/**
 * Answer a question with the tool-driven agent.
 * @param {string} question  the current user message
 * @param {{history?: {role:"user"|"assistant", content:string}[], log?: object}} opts
 */
export async function answerQuestionAgentic(question, { history = [], log, signal } = {}) {
  const dataset = loadDataset();

  // Grounding accumulator. ground(datum) assigns a gN id, stores it, returns the id.
  const grounding = [];
  let gN = 0;
  const ground = (datum) => {
    const id = `g${++gN}`;
    grounding.push({ id, ...datum });
    return id;
  };
  // Location registry — the map-marker analogue of grounding. Only tools may
  // register locations (GIS properties, geocode results); map blocks reference
  // them by id and the server resolves ids to coordinates after verification.
  const locations = [];
  let locN = 0;
  const location = (loc) => {
    const id = `loc${++locN}`;
    locations.push({ id, ...loc });
    return id;
  };
  // Area registry — the choropleth analogue of locations. census_fetch registers
  // each county/ZCTA it fetched; choropleth blocks reference areas by id and the
  // server attaches authoritative boundary geometry after verification. The same
  // geography registered twice keeps one id, so repeated fetches stay stable.
  const areas = [];
  let areaN = 0;
  const area = (a) => {
    const existing = areas.find((x) => x.type === a.type && x.geoid === a.geoid);
    if (existing) return existing.id;
    const id = `a${++areaN}`;
    areas.push({ id, ...a });
    return id;
  };
  const ctx = { ground, location, area, dataset, log };

  const messages = [
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: question },
  ];
  log?.step(`Understanding the question${history.length ? ` (with ${history.length} earlier turn(s) of context)` : ""}…`);

  let submits = 0;
  let lastVerification = { status: "failed", checks: [], failures: [], unsupported: ["No answer was produced."] };

  for (let iter = 1; iter <= MAX_ITERS; iter++) {
    if (signal?.aborted) {
      log?.warn("Client disconnected — stopping the agent loop before any further model call (saves budget).");
      return finalize(question, null, grounding, { status: "failed", checks: [], failures: [{ ok: false, msg: "Client disconnected." }], unsupported: ["The client disconnected before the answer completed."] }, locations, areas, log);
    }
    const { message } = await callClaude(
      {
        max_tokens: 8192, // hard cap on thinking + text together; xhigh effort thinks more, and big answers (claims + table JSON) ran to ~2.8k on their own
        thinking: { type: "adaptive" }, // Redundant on Fable 5 (thinking is always-on) but KEEP IT: on Opus 4.8 omitting it disables thinking entirely, so it becomes load-bearing again the moment MODEL falls back.
        output_config: { effort: "xhigh" }, // operator choice 2026-06-12: maximize judgment quality (variable/tool/chart selection); "max" deliberately avoided (documented overthinking + latency)
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        tools: TOOLS,
        messages,
      },
      { log, label: `agent-i${iter}` },
    );
    messages.push({ role: "assistant", content: message.content });

    // Claude's safety classifiers (Opus 4.x and Fable 5) can DECLINE a request as a successful response
    // (stop_reason "refusal", HTTP 200). Without this check the loop would nudge
    // the model up to MAX_ITERS times, paying for every attempt, to produce an
    // unexplained refusal. Surface it immediately and in plain English instead.
    if (message.stop_reason === "refusal") {
      const category = message.stop_details?.category || "no named category";
      log?.error(`The model declined this request (safety classifier: ${category}). Stopping — retrying the same request would be refused again.`);
      return finalize(question, null, grounding, {
        status: "failed",
        checks: [],
        failures: [{ ok: false, msg: `The model declined this request (safety classifier: ${category}).` }],
        unsupported: [`The model declined this request (safety classifier: ${category}). Rephrasing the question may help; this is a model-side decline, not a data gap.`],
      });
    }

    const toolUses = message.content.filter((b) => b.type === "tool_use");
    if (!toolUses.length) {
      // Claude replied without using a tool (e.g. plain text). Nudge it back to the protocol.
      log?.warn("Model answered without a tool call; asking it to use submit_answer.");
      messages.push({
        role: "user",
        content: "Please respond by calling a tool: fetch data with get_economic_indicator / get_lcda_fact, or finish with submit_answer. Do not answer in plain text.",
      });
      continue;
    }

    const toolResults = [];
    for (const tu of toolUses) {
      if (tu.name === "submit_answer") {
        submits++;
        const { ok, data, errors } = validateComposed(tu.input);
        if (!ok) {
          log?.warn(`submit_answer attempt ${submits}: invalid structure — ${errors.slice(0, 3).join("; ")}`);
          lastVerification = { status: "failed", checks: [], failures: errors.map((m) => ({ ok: false, msg: m })), unsupported: errors };
          toolResults.push({
            type: "tool_result",
            tool_use_id: tu.id,
            is_error: true,
            content: `Your answer did not match the required structure:\n- ${errors.slice(0, 8).join("\n- ")}\nFix and call submit_answer again.`,
          });
          continue;
        }
        const verification = verifyAnswer(data, grounding, locations, areas);
        lastVerification = verification;
        if (verification.status === "verified") {
          log?.ok(`Answer VERIFIED on submit ${submits} (${verification.checks.length} checks passed).`);
          annotateOverlapCaveat(data, grounding, log);
          return finalize(question, data, grounding, verification, locations, areas, log);
        }
        log?.warn(`submit_answer attempt ${submits}: verification FAILED (${verification.failures.length} issue(s)).`);
        for (const f of verification.unsupported.slice(0, 5)) log?.warn(`    · ${f}`);
        if (submits >= MAX_SUBMITS) {
          log?.error(`Refusing after ${submits} failed verification attempts — will not show an unverified answer.`);
          return finalize(question, null, grounding, verification);
        }
        toolResults.push({
          type: "tool_result",
          tool_use_id: tu.id,
          is_error: true,
          content:
            `Your answer FAILED verification:\n- ${verification.unsupported.slice(0, 8).join("\n- ")}\n` +
            `Every claim's value must EXACTLY equal its grounding_id's value, prose numbers must be {{claim_id}} tokens, and charts/tables may only reference existing claim ids. ` +
            `If you're missing data, fetch it with a tool first, then call submit_answer again.`,
        });
      } else {
        const out = await executeTool(tu.name, tu.input, ctx);
        toolResults.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(out) });
      }
    }

    messages.push({ role: "user", content: toolResults });
  }

  log?.error(`No verified answer within ${MAX_ITERS} turns — refusing rather than showing an unverified result.`);
  return finalize(question, null, grounding, lastVerification);
}
