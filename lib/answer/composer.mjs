// Selects the answer composer. Defaults to the MOCK composer (zero spend) so the
// app can run and be developed without live model calls. Set COMPOSER_MODE=live
// to use the live Claude model (MODEL in lib/ai/anthropic.mjs, currently Claude
// Opus 4.8; real spend, capped by AI_BUDGET_USD).

import { mockCompose } from "./compose-mock.mjs";
import { claudeCompose } from "./compose-claude.mjs";

export function composerMode() {
  return process.env.COMPOSER_MODE === "live" ? "live" : "mock";
}

export function getComposer() {
  return composerMode() === "live" ? claudeCompose : mockCompose;
}
