// Mock composers used to test the pipeline WITHOUT a live Claude call.
//
// `mockCompose` builds a correctly-grounded answer (the happy path).
// `mockComposeBad` deliberately fabricates a value and injects an ungrounded
// number in prose, so we can prove the verifier catches a wrong answer.

export function mockCompose(question, grounding) {
  const usable = grounding.filter((g) => g.value != null);
  const unavailable = grounding.filter((g) => g.value == null);

  const claims = usable.map((g, i) => ({
    id: `c${i + 1}`,
    label: g.label,
    value: g.value,
    unit: g.unit,
    grounding_id: g.id,
  }));

  const token = (c) => `{{${c.id}}}`;
  const summary = claims.length
    ? `Here is what the data shows for Liberty County: ${claims.map((c) => `${c.label} is ${token(c)}`).join("; ")}.`
    : `No supporting data was available to answer: ${question}.`;

  const blocks = [{ type: "text", text: summary }];

  // Add a bar chart if there are 2+ claims sharing a unit.
  const byUnit = {};
  for (const c of claims) (byUnit[c.unit || ""] ||= []).push(c);
  for (const [unit, cs] of Object.entries(byUnit)) {
    if (cs.length >= 2) {
      blocks.push({
        type: "chart",
        chart_type: "bar",
        title: `Liberty County — comparison${unit ? ` (${unit})` : ""}`,
        source_note: "Source: see grounding for each value.",
        points: cs.map((c) => ({ label: c.label, claim_id: c.id })),
      });
      break;
    }
  }

  if (unavailable.length) {
    blocks.push({
      type: "callout",
      variant: "warning",
      text: `Some requested data was unavailable: ${unavailable.map((g) => g.label).join(", ")}.`,
    });
  }

  return { summary, blocks, claims, data_gaps: unavailable.map((g) => g.label) };
}

export function mockComposeBad(question, grounding) {
  const good = mockCompose(question, grounding);
  // Fabricate: alter the first claim's value so it no longer matches its source.
  if (good.claims[0]?.value != null) {
    good.claims[0] = { ...good.claims[0], value: good.claims[0].value + 12345 };
  }
  // Sneak an ungrounded number into prose.
  good.blocks.unshift({
    type: "callout",
    variant: "info",
    text: "Median household income is about $99,999, among the highest in the region.",
  });
  return good;
}
