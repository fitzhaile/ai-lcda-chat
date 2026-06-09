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
  const haveData = grounding.some((g) => g.value != null);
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

    const verification = verifyAnswer(data, grounding);
    if (verification.status === "verified") {
      log?.ok(`Answer VERIFIED on attempt ${attempt} (${verification.checks.length} checks passed).`);
      return finalize(question, data, grounding, verification, haveData);
    }

    log?.warn(`Attempt ${attempt}: verification FAILED (${verification.failures.length} issue(s)) — regenerating.`);
    for (const f of verification.unsupported.slice(0, 5)) log?.warn(`    · ${f}`);
    lastErrors = verification.unsupported;
  }

  log?.error(`No verified answer after ${maxAttempts} attempts — refusing to show an unverified result.`);
  return finalize(question, null, grounding, { status: "failed", checks: [], failures: lastErrors.map((m) => ({ ok: false, msg: m })), unsupported: lastErrors }, haveData);
}

function finalize(question, data, grounding, verification, haveData) {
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
    data_availability: !haveData ? "unavailable" : data?.data_gaps?.length ? "partial" : "ok",
  };
}
