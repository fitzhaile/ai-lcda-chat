// The verification gate. Confirms an answer is fully grounded BEFORE it is shown.
// A failure means the answer is regenerated or refused — never silently corrected.

const REL_TOLERANCE = 0.005; // 0.5% for non-integer matches

function valuesMatch(claimVal, groundVal) {
  if (claimVal == null && groundVal == null) return true;
  if (claimVal == null || groundVal == null) return false;
  if (Number.isInteger(groundVal) && Number.isInteger(claimVal)) return claimVal === groundVal;
  const denom = Math.abs(groundVal) || 1;
  return Math.abs(claimVal - groundVal) / denom <= REL_TOLERANCE;
}

// "Dangerous" ungrounded numbers in prose: currency, percentages, decimals, and
// any number with 4+ digits. Bare small counts ("5 parks") and 4-digit years are
// allowed so we don't false-fail on dates and obvious counts.
function strayNumbers(text) {
  const body = String(text).replace(/\{\{[^}]+\}\}/g, ""); // drop claim tokens
  const out = [];
  const re = /\$\s?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)?\s?%|\d[\d,]{3,}(?:\.\d+)?|\d+\.\d+/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const tok = m[0].trim();
    if (/^\d{4}$/.test(tok) && Number(tok) >= 1900 && Number(tok) <= 2099) continue; // year
    out.push(tok);
  }
  return out;
}

export function verifyAnswer(composed, grounding) {
  const gById = new Map(grounding.map((g) => [g.id, g]));
  const claimById = new Map(composed.claims.map((c) => [c.id, c]));
  const checks = [];
  const add = (ok, msg) => checks.push({ ok, msg });

  // 1) Each claim references real grounding and matches its value.
  for (const c of composed.claims) {
    const g = gById.get(c.grounding_id);
    if (!g) {
      add(false, `Claim ${c.id} ("${c.label}") references unknown grounding ${c.grounding_id}.`);
      continue;
    }
    if (!valuesMatch(c.value, g.value)) {
      add(false, `Claim ${c.id} value ${c.value} ≠ ${g.source} value ${g.value} ("${g.label}").`);
    } else {
      add(true, `Claim ${c.id} matches ${g.source}: ${g.label} = ${g.value}.`);
    }
  }

  // 2) Every claim referenced by a block must exist.
  for (const b of composed.blocks) {
    if (b.type === "chart") {
      for (const p of b.points) {
        if (!claimById.has(p.claim_id)) add(false, `Chart "${b.title}" references unknown claim ${p.claim_id}.`);
      }
    } else if (b.type === "table") {
      for (const row of b.rows) {
        for (const cell of row) {
          if (cell.claim_id && !claimById.has(cell.claim_id)) add(false, `Table "${b.title}" references unknown claim ${cell.claim_id}.`);
        }
      }
    }
  }

  // 3) No ungrounded numbers in prose (summary, text, callout).
  const proseSources = [["summary", composed.summary], ...composed.blocks
    .filter((b) => b.type === "text" || b.type === "callout")
    .map((b) => [b.type, b.text])];
  for (const [where, text] of proseSources) {
    const stray = strayNumbers(text);
    if (stray.length) add(false, `${where} contains ungrounded number(s): ${stray.join(", ")} — numbers must be claim tokens {{...}}.`);
  }

  const failures = checks.filter((c) => !c.ok);
  return {
    status: failures.length === 0 ? "verified" : "failed",
    checks,
    failures,
    unsupported: failures.map((f) => f.msg),
  };
}
