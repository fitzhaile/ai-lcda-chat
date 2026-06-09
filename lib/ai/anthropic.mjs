// Budget-guarded Claude (Opus 4.8) client.
//
// Every call's actual cost is computed from response.usage and accumulated into a
// PERSISTENT ledger (data/ai-usage.json) so the spend cap holds across separate
// process runs — not just within one script. Before each call we refuse if the
// running total plus a conservative per-call ceiling could exceed AI_BUDGET_USD.

import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";

export const MODEL = "claude-opus-4-8";

// Opus 4.8 pricing, USD per token (verified against the pricing page 2026-06-04).
const PRICING = {
  input: 5 / 1e6,
  output: 25 / 1e6,
  cache_write_5m: 6.25 / 1e6,
  cache_read: 0.5 / 1e6,
};

const DATA_DIR = process.env.DATA_DIR || "./data";
const LEDGER_PATH = join(DATA_DIR, "ai-usage.json");
const BUDGET_USD = Number(process.env.AI_BUDGET_USD || "5");
const MAX_CALL_USD = 0.3; // conservative ceiling for a single call; stop before any overrun

export class BudgetExceededError extends Error {}

export function costOf(usage) {
  return (
    (usage.input_tokens || 0) * PRICING.input +
    (usage.output_tokens || 0) * PRICING.output +
    (usage.cache_creation_input_tokens || 0) * PRICING.cache_write_5m +
    (usage.cache_read_input_tokens || 0) * PRICING.cache_read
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
  const cost = costOf(res.usage);
  ledger.total_usd += cost;
  ledger.calls.push({
    at: new Date().toISOString(),
    label: label || null,
    usage: res.usage,
    cost_usd: Number(cost.toFixed(6)),
  });
  saveLedger(ledger);
  log?.info(
    `Claude ${label ? `(${label}) ` : ""}— in:${res.usage.input_tokens} out:${res.usage.output_tokens} cacheR:${res.usage.cache_read_input_tokens ?? 0} → $${cost.toFixed(4)} | total $${ledger.total_usd.toFixed(4)}/$${BUDGET_USD.toFixed(2)}`,
  );
  return { message: res, cost };
}
