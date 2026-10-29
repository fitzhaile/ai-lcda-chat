// The live Claude composer (model = MODEL in lib/ai/anthropic.mjs). Same interface as the mock composer, so it
// drops into the orchestrator and is protected by the same verification gate.
//
// It turns the question + grounding into the strict, claim-bound ComposedAnswer
// shape. Numbers may only come from grounding; every number is a claim; prose
// references claims via {{cN}} tokens. The orchestrator validates the result with
// zod and verifies every claim, regenerating (with the errors fed back) on failure.

import { callClaude } from "../ai/anthropic.mjs";

const SYSTEM = `You are the answer composer for the Liberty County Development Authority (LCDA) economic-development Q&A app. You turn a user question plus a fixed set of GROUNDING data points into a structured, data-backed answer for site selectors, investors, and the public.

ABSOLUTE RULES — the app rejects any answer that breaks these:
1. You may ONLY use numeric values that appear in the GROUNDING list. Never invent, estimate, recall from training, or calculate a new number. If a value is not in GROUNDING, you do not have it.
2. Every number in your answer must be a CLAIM in "claims". A claim has: id (e.g. "c1"), label, value (a number EXACTLY equal to the grounding item's value, or null), optional unit, and grounding_id (the [gN] id it came from).
3. In all prose (summary, text blocks, callout blocks) reference numbers ONLY by claim token "{{c1}}". NEVER write a digit, %, or $ amount directly in prose. (Plain words like "both parks" are fine; any actual data value must be a claim token.)
4. Charts: each point is {label, claim_id}. Tables: each cell is {"claim_id":"cN"} for a value or {"text":"..."} for a label. Never put a raw number in a chart point or table cell.
5. If a grounding item is UNAVAILABLE (null value), do NOT state a number for it. List it in "data_gaps" and, if relevant, add a warning callout. Never fabricate it.
6. Sourcing: grounding values are already the authoritative figures. If a grounding note says LCDA's website states a different figure, you may mention that discrepancy qualitatively (e.g. "higher than the figure published on LCDA's site") but must NOT cite a specific number for the LCDA figure — it is not in grounding.

CHOOSING THE FORMAT (decide automatically from the question and data):
- Single value / short factual answer → a concise "summary", optionally one text block.
- Comparison of 2+ like values → a "bar" chart plus a one-line summary.
- A share of a whole → "pie" or "doughnut". A time series → "line".
- Several rows of structured values → a "table".
- Always write a clear plain-English "summary" (1-3 sentences), using claim tokens for any numbers.
- Give charts/tables a descriptive "title" and a "source_note" when useful.

OUTPUT FORMAT:
Return STRICT JSON ONLY — no markdown, no code fences, no commentary before or after. Exact shape:
{
  "summary": string,
  "claims": [ { "id": string, "label": string, "value": number|null, "unit"?: string, "grounding_id": string } ],
  "blocks": [
      { "type":"text", "text": string }
    | { "type":"callout", "variant":"info"|"warning"|"success", "text": string }
    | { "type":"chart", "chart_type":"bar"|"line"|"pie"|"doughnut"|"radar"|"scatter"|"polar", "title": string, "source_note"?: string, "points":[{"label":string,"claim_id":string}] }
    | { "type":"table", "title": string, "columns": string[], "rows": [[ {"claim_id":string} | {"text":string} ]], "source_note"?: string }
  ],
  "data_gaps": string[]
}`;

function formatGrounding(grounding) {
  if (!grounding.length) return "(no grounding data is available for this question)";
  return grounding
    .map((g) => {
      if (g.value == null) {
        return `[${g.id}] ${g.label} = UNAVAILABLE${g.note ? ` — ${g.note}` : ""}`;
      }
      const unit = g.unit ? ` (unit: ${g.unit})` : "";
      const src = g.source_name ? ` — source: ${g.source_name}${g.as_of ? ` (as of ${g.as_of})` : ""}` : "";
      const note = g.note ? ` Note: ${g.note}` : "";
      return `[${g.id}] ${g.label} = ${g.value}${unit}${src}.${note}`;
    })
    .join("\n");
}

function stripFences(s) {
  let t = String(s).trim();
  if (t.startsWith("```")) t = t.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return t.trim();
}

export async function claudeCompose(question, grounding, { attempt = 1, previousErrors = [], log } = {}) {
  let user =
    `GROUNDING (the ONLY values you may use):\n${formatGrounding(grounding)}\n\n` +
    `QUESTION: ${question}\n\n` +
    `Compose the answer now as STRICT JSON only.`;

  if (attempt > 1 && previousErrors.length) {
    user +=
      `\n\nYour previous attempt FAILED verification with these problems:\n- ` +
      previousErrors.slice(0, 8).join("\n- ") +
      `\nReturn corrected JSON. Every number must be a claim whose value exactly equals its grounding value, and all prose must reference claims via {{claim_id}} tokens only.`;
  }

  const { message } = await callClaude(
    {
      max_tokens: 8192, // thinking shares this cap with the answer JSON (matches agent.mjs)
      output_config: { effort: "xhigh" }, // parity with the agent path — without this the composer silently ran at the default "high" while agent.mjs ran "xhigh", so the two paths were not comparable.
      thinking: { type: "adaptive" }, // Redundant on Fable 5 (always-on) but KEEP IT — required on Opus 4.8 for thinking to run at all (parity with the agent path)
      system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
    },
    { log, label: `compose-a${attempt}` },
  );

  // A safety decline is a SUCCESSFUL response (HTTP 200, stop_reason "refusal") that
  // carries no text. Without this check the JSON.parse below fails and reports
  // "Claude returned non-JSON output" with an empty tail — sending the operator to
  // hunt a formatting bug that does not exist. Name the real cause instead. The
  // agent path has had this check since ME-12; this is the same fix here.
  if (message.stop_reason === "refusal") {
    const category = message.stop_details?.category || "no named category";
    throw new Error(
      `The model declined this request (safety classifier: ${category}) — it returned a refusal, not an answer. This is a model-side decline, not a data or formatting problem. Rephrasing the question may help; retrying the identical request will be refused again.`,
    );
  }
  // Same class of misleading diagnostic: a hit max_tokens cap truncates the JSON
  // mid-object, so the parse fails for a reason that has nothing to do with format.
  if (message.stop_reason === "max_tokens") {
    throw new Error(
      `The answer was cut off at the max_tokens cap (8192) (stop_reason "max_tokens"), so its JSON is incomplete. This is a length problem, not a formatting one — raise max_tokens in compose-claude.mjs or ask a narrower question.`,
    );
  }

  const text = message.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();

  try {
    return JSON.parse(stripFences(text));
  } catch (e) {
    throw new Error(`Claude returned non-JSON output (${e.message}). First 120 chars: ${text.slice(0, 120)}`);
  }
}
