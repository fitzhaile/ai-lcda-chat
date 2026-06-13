// Budget-guarded Claude (Opus 4.8) client. (Was Fable 5 2026-06-10 → -13; fell
// back to Opus 4.8 when Fable access ended. PRICING is per-model and keyed off the
// response's reported model, so the MODEL swap was the only required change.)
//
// Every call's actual cost is computed from response.usage and accumulated into a
// PERSISTENT ledger (data/ai-usage.json) so the spend cap holds across separate
// process runs — not just within one script. Before each call we refuse if the
// running total plus a conservative per-call ceiling could exceed AI_BUDGET_USD.

import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

export const MODEL = "claude-opus-4-8";

// Per-model pricing, USD per token (verified against the live pricing page
// 2026-06-10). Costs are computed from the model the RESPONSE reports it was
// served by, so switching MODEL (e.g. back to Opus 4.8 when the budget calls
// for it) — or a future fallback-served response — prices itself correctly
// with no second edit. An unknown response model falls back to MODEL's table
// with a logged warning rather than silently mispricing.
const PRICING_BY_MODEL = {
  "claude-fable-5": { input: 10 / 1e6, output: 50 / 1e6, cache_write_5m: 12.5 / 1e6, cache_read: 1 / 1e6 },
  "claude-opus-4-8": { input: 5 / 1e6, output: 25 / 1e6, cache_write_5m: 6.25 / 1e6, cache_read: 0.5 / 1e6 },
};

const DATA_DIR = process.env.DATA_DIR || "./data";
const LEDGER_PATH = join(DATA_DIR, "ai-usage.json");
const BUDGET_USD = Number(process.env.AI_BUDGET_USD || "5");
const MAX_CALL_USD = 0.5; // conservative single-call ceiling; stop before any overrun. 0.5 is comfortably above an Opus 4.8 call's cost and stays safe if MODEL is raised to a pricier model again.

export class BudgetExceededError extends Error {}

export function costOf(usage, model = MODEL, { log } = {}) {
  let p = PRICING_BY_MODEL[model];
  if (!p) {
    log?.warn(`No pricing table for model "${model}" — pricing this call at ${MODEL} rates. Add it to PRICING_BY_MODEL to fix the ledger.`);
    p = PRICING_BY_MODEL[MODEL];
  }
  return (
    (usage.input_tokens || 0) * p.input +
    (usage.output_tokens || 0) * p.output +
    (usage.cache_creation_input_tokens || 0) * p.cache_write_5m +
    (usage.cache_read_input_tokens || 0) * p.cache_read
  );
}

function loadLedger() {
  if (!existsSync(LEDGER_PATH)) return { total_usd: 0, calls: [] };
  try {
    return JSON.parse(readFileSync(LEDGER_PATH, "utf8"));
  } catch {
    return { total_usd: 0, calls: [] };
  }
}

function saveLedger(l) {
  mkdirSync(dirname(LEDGER_PATH), { recursive: true });
  writeFileSync(LEDGER_PATH, JSON.stringify(l, null, 2), "utf8");
}

export function budgetStatus() {
  const total = loadLedger().total_usd;
  return { total, budget: BUDGET_USD, remaining: Math.max(0, BUDGET_USD - total), calls: loadLedger().calls.length };
}

let _client = null;
function client() {
  if (!_client) {
    if (!process.env.ANTHROPIC_API_KEY) {
      throw new Error("ANTHROPIC_API_KEY is not set — add it to .env and run with --env-file=.env.");
    }
    _client = new Anthropic(); // reads ANTHROPIC_API_KEY from the environment
  }
  return _client;
}

/**
 * Budget-guarded messages.create. Throws BudgetExceededError BEFORE calling if the
 * cap could be exceeded. Records real usage/cost to the persistent ledger after.
 */
export async function callClaude(params, { log, label } = {}) {
  const ledger = loadLedger();
  if (ledger.total_usd + MAX_CALL_USD > BUDGET_USD) {
    throw new BudgetExceededError(
      `Budget guard hit: spent $${ledger.total_usd.toFixed(4)} of $${BUDGET_USD.toFixed(2)}. Refusing further live calls. Tell the operator and wait.`,
    );
  }

  const res = await client().messages.create({ model: MODEL, ...params });
  const servedBy = res.model || MODEL; // the RESPONSE's model is the observed fact (matters if a fallback or alias ever serves the call)
  const cost = costOf(res.usage, servedBy, { log });
  ledger.total_usd += cost;
  ledger.calls.push({
    at: new Date().toISOString(),
    label: label || null,
    model: servedBy, // recorded per call so the ledger stays auditable across model switches
    usage: res.usage,
    cost_usd: Number(cost.toFixed(6)),
  });
  saveLedger(ledger);
  log?.info(
    `Claude ${label ? `(${label}) ` : ""}— in:${res.usage.input_tokens} out:${res.usage.output_tokens} cacheR:${res.usage.cache_read_input_tokens ?? 0} → $${cost.toFixed(4)} | total $${ledger.total_usd.toFixed(4)}/$${BUDGET_USD.toFixed(2)}`,
  );
  return { message: res, cost };
}
