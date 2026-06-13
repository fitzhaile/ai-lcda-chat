// Offline contract tests for get_lcda_fact (no API, no Claude). Guards the exact
// bug classes hit in this codebase:
//   • the guaranteed-refusal bug — groundMeasure once returned a grounding id
//     WITHOUT its value, so every claim citing it failed verification and the
//     answer refused. Here: every grounding_id the tool emits MUST travel with a
//     numeric value, and that value MUST equal what was stored in the grounding
//     ledger (the verifier's invariant). A bare "gN" string where a value belongs
//     fails loudly.
//   • completeness — narrative categories MUST auto-attach site_context; the two
//     excluded categories MUST NOT.
// Full coverage: iterates EVERY get_lcda_fact category, not a sample.
// Run: node --env-file=.env scripts/test-lcda-facts.mjs

import { executeTool, loadDataset } from "../lib/answer/tools.mjs";

let pass = 0, fail = 0;
const assert = (ok, what) => { ok ? pass++ : fail++; console.log(`  ${ok ? "✓" : "✗ FAIL:"} ${what}`); return ok; };

const ALL_CATEGORIES = [
  "industrial_parks", "sites_and_buildings", "major_employers", "economic_indicators",
  "incentives", "workforce", "logistics", "climate", "permitting", "utilities", "contact",
];
const ENRICHABLE = new Set(["incentives", "workforce", "logistics", "climate", "permitting", "utilities", "industrial_parks", "sites_and_buildings", "major_employers"]);

const dataset = loadDataset();
if (!dataset) { console.error("No dataset on disk — cannot run."); process.exit(1); }

// Walk an arbitrary result object; for every {grounding_id} reference, return it
// paired with its sibling `value`. This is how the refusal bug surfaces: the bug
// produced grounding_id strings with NO accompanying value.
function collectGroundRefs(node, out = []) {
  if (Array.isArray(node)) { for (const x of node) collectGroundRefs(x, out); return out; }
  if (node && typeof node === "object") {
    if (typeof node.grounding_id === "string") out.push({ grounding_id: node.grounding_id, value: node.value, label: node.label });
    for (const k of Object.keys(node)) {
      // Catch the BUG SIGNATURE: a VALUE field that is a bare "gN" string instead
      // of a {value, grounding_id} object. A field literally named grounding_id /
      // area_id / location_id is SUPPOSED to be a bare id string — exclude those.
      if (k !== "grounding_id" && k !== "area_id" && k !== "location_id" && typeof node[k] === "string" && /^g\d+$/.test(node[k])) out.push({ bareIdLeak: true, field: k, grounding_id: node[k] });
      else if (k !== "grounding_id") collectGroundRefs(node[k], out);
    }
  }
  return out;
}

for (const category of ALL_CATEGORIES) {
  console.log(`\n== get_lcda_fact: ${category} ==`);
  // Fresh grounding ledger per category so we can verify value-consistency.
  const store = new Map();
  let n = 0;
  const ctx = {
    ground: (d) => { const id = `g${++n}`; store.set(id, d); return id; },
    location: (l) => `loc-${l.name}`,
    dataset,
    log: { step() {}, ok() {}, warn() {}, info() {}, error() {} },
  };
  const r = await executeTool("get_lcda_fact", { category }, ctx);
  assert(!r.error, `returns without error${r.error ? " — " + r.error : ""}`);

  const refs = collectGroundRefs(r);
  const bareLeaks = refs.filter((x) => x.bareIdLeak);
  assert(bareLeaks.length === 0, `no numeric field is a bare grounding-id string (the refusal-bug signature)${bareLeaks.length ? " — leaked: " + bareLeaks.map((x) => x.field).join(", ") : ""}`);

  const valued = refs.filter((x) => !x.bareIdLeak);
  const missingValue = valued.filter((x) => typeof x.value !== "number");
  assert(missingValue.length === 0, `every grounding_id travels with a numeric value (${valued.length} grounded field(s))${missingValue.length ? " — value-less: " + missingValue.map((x) => x.grounding_id).join(", ") : ""}`);

  // The verifier invariant: each result value must EQUAL the value stored in the ledger.
  const mismatched = valued.filter((x) => store.has(x.grounding_id) && store.get(x.grounding_id).value !== x.value);
  assert(mismatched.length === 0, `each value matches its grounding-ledger entry (verifier would pass)${mismatched.length ? " — mismatch: " + mismatched.map((x) => x.grounding_id).join(", ") : ""}`);

  // Completeness: site_context attached iff enrichable.
  if (ENRICHABLE.has(category)) {
    assert(!!r.site_context?.passages?.length, `auto-attaches site_context for the narrative topic (${r.site_context?.passages?.length || 0} passage(s))`);
  } else {
    assert(!r.site_context, `does NOT auto-attach site_context (agency-comparable / complete category)`);
  }
}

console.log(`\n${pass} passed, ${fail} failed${fail ? " — see ✗ lines above" : ""}`);
process.exitCode = fail ? 1 : 0;
