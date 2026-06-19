// Budget-guarded Claude (Opus 4.8) client. (Was Fable 5 2026-06-10 → -13; fell
// back to Opus 4.8 when Fable access ended. PRICING is per-model and keyed off the
// response's reported model, so the MODEL swap was the only required change.)
//
// Every call's actual cost is computed from response.usage and accumulated into a
// PERSISTENT ledger (data/ai-usage.json) so the spend cap holds across separate
// process runs — not just within one script. Before each call we refuse if the
// running total plus a conservative per-call ceiling could exceed AI_BUDGET_USD.

import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";

export const MODEL = "claude-opus-4-8";

// Per-model pricing, USD per token (verified against the live pricing page
// 2026-06-10). Costs are computed from the model the RESPONSE reports it was
// served by, so switching MODEL (e.g. back to Opus 4.8 when the budget calls
// for it) — or a future fallback-served response — prices itself correctly
// with no second edit. An unknown response model falls back to MODEL's table
// with a logged warning rather than silently mispricing.
const PRICING_BY_MODEL = {
  // cache_write_5m = 1.25× input, cache_write_1h = 2× input (Anthropic cache-write pricing).
  "claude-fable-5": { input: 10 / 1e6, output: 50 / 1e6, cache_write_5m: 12.5 / 1e6, cache_write_1h: 20 / 1e6, cache_read: 1 / 1e6 },
  "claude-opus-4-8": { input: 5 / 1e6, output: 25 / 1e6, cache_write_5m: 6.25 / 1e6, cache_write_1h: 10 / 1e6, cache_read: 0.5 / 1e6 },
};

const DATA_DIR = process.env.DATA_DIR || "./data";
const LEDGER_PATH = join(DATA_DIR, "ai-usage.json");
const BUDGET_USD = Number(process.env.AI_BUDGET_USD || "5");
const MAX_CALL_USD = 0.75; // single-call ceiling reserved before each call, sized ABOVE the observed worst case (max $0.5686 over 497 Opus 4.8 calls) with headroom, so a boundary call can't slip the cap. The guard refuses when total + this could exceed BUDGET_USD.

export class BudgetExceededError extends Error {}

export function costOf(usage, model = MODEL, { log } = {}) {
  let p = PRICING_BY_MODEL[model];
  if (!p) {
    log?.warn(`No pricing table for model "${model}" — pricing this call at ${MODEL} rates. Add it to PRICING_BY_MODEL to fix the ledger.`);
    p = PRICING_BY_MODEL[MODEL];
  }
  // Price 5-minute and 1-hour cache writes separately when the breakdown is present;
  // fall back to the total at the 5m rate if an older response omits it.
  const cc = usage.cache_creation || {};
  const write5m = cc.ephemeral_5m_input_tokens ?? usage.cache_creation_input_tokens ?? 0;
  const write1h = cc.ephemeral_1h_input_tokens ?? 0;
  return (
    (usage.input_tokens || 0) * p.input +
    (usage.output_tokens || 0) * p.output +
    write5m * p.cache_write_5m +
    write1h * p.cache_write_1h +
    (usage.cache_read_input_tokens || 0) * p.cache_read
  );
}

// A MISSING ledger means "no spend yet" → start fresh at 0. A ledger that EXISTS
// but is unreadable/corrupt must NOT be treated as $0 — that would silently reopen
// the entire budget. In that case fail loud and refuse, so the operator repairs the
// file (or restores a backup) before any further live calls run.
export function loadLedger() {
  if (!existsSync(LEDGER_PATH)) return { total_usd: 0, calls: [] };
  let raw;
  try {
    raw = readFileSync(LEDGER_PATH, "utf8");
  } catch (err) {
    throw new Error(
      `AI spend ledger at ${LEDGER_PATH} exists but could not be read (${err.message}). Refusing to proceed so the budget cap is not silently reset to $0 — check file permissions and disk, then retry.`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `AI spend ledger at ${LEDGER_PATH} is corrupt (invalid JSON: ${err.message}). Refusing to treat it as $0 spent, which would reopen the full $${BUDGET_USD.toFixed(2)} budget. Inspect/repair the file (a backup may exist alongside it) before running live calls again.`,
    );
  }
  if (typeof parsed.total_usd !== "number" || !Array.isArray(parsed.calls)) {
    throw new Error(
      `AI spend ledger at ${LEDGER_PATH} is missing its total_usd/calls fields. Refusing to proceed rather than reset the spend cap — inspect/repair the file first.`,
    );
  }
  return parsed;
}

// Atomic write: serialize to a sibling temp file, then rename over the target.
// rename(2) within one directory is atomic, so a crash or a concurrent reader never
// sees a half-written ledger (the torn-file case that previously let loadLedger
// silently reset the budget to $0).
export function saveLedger(l) {
  mkdirSync(dirname(LEDGER_PATH), { recursive: true });
  const tmp = `${LEDGER_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(l, null, 2), "utf8");
  renameSync(tmp, LEDGER_PATH);
}

// In-process serialization for everything that reads-then-writes the ledger.
// callClaude does load → budget-check → await the model call → add cost → save;
// without a lock two concurrent calls both load the same total, both slip past the
// guard, and the second save clobbers the first (lost spend + lost audit row). This
// promise chain runs each ledger-touching task strictly after the previous settles.
// Exported so future ledger-mutating tooling (and the tests) stay serialized with
// callClaude. Trade-off: live model calls run one-at-a-time per process — fine for a
// single-instance, low-concurrency deployment; revisit if high concurrency arrives.
let _ledgerChain = Promise.resolve();
export function withLedgerLock(task) {
  const result = _ledgerChain.then(task, task);
  _ledgerChain = result.then(() => {}, () => {});
  return result;
}

export function budgetStatus() {
  const l = loadLedger(); // one read (a second loadLedger() risked a cross-process race + double I/O)
  return { total: l.total_usd, budget: BUDGET_USD, remaining: Math.max(0, BUDGET_USD - l.total_usd), calls: l.calls.length };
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
  // The ENTIRE load → guard-check → call → record sequence runs under the ledger
  // lock so concurrent callers can't both pass the guard or clobber each other's
  // saved spend. (See withLedgerLock for the single-process serialization trade-off.)
  return withLedgerLock(async () => {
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
  });
}
