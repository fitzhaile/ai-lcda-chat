// Orchestrates a verified answer: plan -> ground -> compose -> verify -> finalize.
//
// The `compose` function is injected (a mock today, the Claude composer once
// approved), so the whole accuracy pipeline is testable without a live model.
// On verification failure it regenerates up to maxAttempts; if it still can't
// verify, it returns an unverified result rather than showing a wrong answer.

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { planQuestion } from "./plan.mjs";
import { buildGrounding } from "./grounding.mjs";
import { verifyAnswer } from "./verify.mjs";
import { validateComposed } from "./schema.mjs";

function loadDataset() {
  const p = join(process.env.DATA_DIR || "./data", "dataset", "dataset.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;
}

export async function answerQuestion(question, { compose, log, maxAttempts = 2 } = {}) {
  if (typeof compose !== "function") throw new Error("answerQuestion needs a `compose` function.");

  const dataset = loadDataset();
  const plan = planQuestion(question);
  log?.step(`Plan → metrics:[${plan.metrics.join(", ") || "—"}] internal:[${plan.internalKeys.join(", ") || "—"}] parks:${plan.parks} employers:${plan.employers}`);

  const grounding = await buildGrounding({ ...plan, dataset }, { log });
  log?.info(`Grounding: ${grounding.length} datum(s), ${grounding.filter((g) => g.value != null).length} with values.`);

  let lastErrors = [];
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let raw;
    try {
      raw = await compose(question, grounding, { attempt, previousErrors: lastErrors, log });
    } catch (e) {
      log?.warn(`Compose attempt ${attempt} threw: ${e.message}`);
      lastErrors = [e.message];
      continue;
    }

    const { ok, data, errors } = validateComposed(raw);
    if (!ok) {
      log?.warn(`Attempt ${attempt}: invalid answer structure — ${errors.slice(0, 3).join("; ")}`);
      lastErrors = errors;
      continue;
    }

    const verification = verifyAnswer(data, grounding, [], []); // mock path registers NO locations/areas (no map/choropleth blocks) — pass them explicitly so this can't drift from the agent's 4-arg contract
    if (verification.status === "verified") {
      log?.ok(`Answer VERIFIED on attempt ${attempt} (${verification.checks.length} checks passed).`);
      return finalize(question, data, grounding, verification);
    }

    log?.warn(`Attempt ${attempt}: verification FAILED (${verification.failures.length} issue(s)) — regenerating.`);
    for (const f of verification.unsupported.slice(0, 5)) log?.warn(`    · ${f}`);
    lastErrors = verification.unsupported;
  }

  log?.error(`No verified answer after ${maxAttempts} attempts — refusing to show an unverified result.`);
  return finalize(question, null, grounding, { status: "failed", checks: [], failures: lastErrors.map((m) => ({ ok: false, msg: m })), unsupported: lastErrors });
}

function finalize(question, data, grounding, verification) {
  const sources_used = [...new Set(grounding.filter((g) => g.value != null).map((g) => g.source))];
  const sources_attempted = [...new Set(grounding.map((g) => g.source))];
  return {
    question,
    verified: verification.status === "verified",
    verification,
    answer: data, // ComposedAnswer or null
    grounding,
    sources_used,
    sources_attempted,
    // Key off the composed answer (a refusal = data null), not merely whether data was
    // fetched — matches the agent path, so a refusal can't report data_availability "ok".
    data_availability: !data ? "unavailable" : data?.data_gaps?.length ? "partial" : "ok",
  };
}
