// The verification gate. Confirms an answer is fully grounded BEFORE it is shown.
// A failure means the answer is regenerated or refused — never silently corrected.

const REL_TOLERANCE = 0.005; // 0.5% for non-integer matches

function valuesMatch(claimVal, groundVal) {
  if (claimVal == null && groundVal == null) return true;
  if (claimVal == null || groundVal == null) return false;
  if (Number.isInteger(groundVal)) return claimVal === groundVal; // integer source value ⇒ exact match (a non-integer claim like 66826.3 must NOT drift past 66826)
  const denom = Math.abs(groundVal) || 1;
  return Math.abs(claimVal - groundVal) / denom <= REL_TOLERANCE;
}

// "Dangerous" ungrounded numbers in user-visible text: currency (incl. "$2.5M"
// magnitude shorthand), percentages, decimals, and any number of 4+ digits (with
// or without thousands commas). Bare small counts ("5 parks") and 4-digit years
// are allowed so we don't false-fail on dates and obvious counts.
// Two deliberate non-matches:
//   - digit runs attached to letters/underscores ("B19013_001E", "FY2025", "I-95
//     Exit 76") are identifiers, not figures, and are never flagged;
//   - `allowedNames` (place/property names a tool returned, e.g. the GIS property
//     "20,000 Industrial Building") are stripped before scanning — a tool-given
//     name is tool truth and may be quoted verbatim anywhere.
function strayNumbers(text, allowedNames = []) {
  let body = String(text).replace(/\{\{[^}]+\}\}/g, " "); // drop claim tokens
  for (const name of allowedNames) body = body.split(name).join(" "); // drop tool-given names
  const out = [];
  const re =
    /(?<![A-Za-z0-9_])(?:\$\s?\d+(?:,\d{3})*(?:\.\d+)?(?:[KkMmBb](?![A-Za-z0-9_]))?|\d+(?:,\d{3})*(?:\.\d+)?\s?%|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{4,}(?:\.\d+)?|\d+\.\d+|\d+(?:\.\d+)?[KkMmBb](?![A-Za-z0-9_]))(?![A-Za-z0-9_])/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const tok = m[0].trim();
    if (/^\d{4}$/.test(tok) && Number(tok) >= 1900 && Number(tok) <= 2099) continue; // year
    out.push(tok);
  }
  return out;
}

export function verifyAnswer(composed, grounding, locations = [], areas = []) {
  const gById = new Map(grounding.map((g) => [g.id, g]));
  const claimById = new Map(composed.claims.map((c) => [c.id, c]));
  const locById = new Map(locations.map((l) => [l.id, l]));
  const areaById = new Map(areas.map((a) => [a.id, a]));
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
        if (p.x_claim_id && !claimById.has(p.x_claim_id)) add(false, `Chart "${b.title}" references unknown x-axis claim ${p.x_claim_id}.`);
      }
    } else if (b.type === "table") {
      for (const row of b.rows) {
        for (const cell of row) {
          if (cell.claim_id && !claimById.has(cell.claim_id)) add(false, `Table "${b.title}" references unknown claim ${cell.claim_id}.`);
        }
      }
    } else if (b.type === "map") {
      // Locations are verified like numbers: every marker must reference a location
      // a tool actually returned (a GIS property or geocode result) — the model
      // cannot place a pin anywhere else, so coordinates cannot be invented.
      for (const mk of b.markers || []) {
        const loc = locById.get(mk.location_id);
        if (!loc) add(false, `Map "${b.title}" references unknown location ${mk.location_id} — markers may only use location ids returned by tools (properties or geocode results).`);
        else if (loc.lat == null || loc.lng == null) add(false, `Map "${b.title}" references location ${mk.location_id} ("${loc.name}") which has no coordinates.`);
        else add(true, `Map marker ${mk.location_id} resolves to ${loc.name} (${loc.source}).`);
      }
    } else if (b.type === "choropleth") {
      // Areas are verified like markers AND numbers: each shaded area must be a
      // tool-registered geography, and its shading value must be a verified claim
      // with an actual value — so neither the shape nor the color can be invented.
      for (const ar of b.areas || []) {
        const a = areaById.get(ar.area_id);
        const c = claimById.get(ar.claim_id);
        if (!a) add(false, `Choropleth "${b.title}" references unknown area ${ar.area_id} — areas may only use area ids returned by census_fetch (the counties/ZCTAs whose data was actually fetched).`);
        else if (!c) add(false, `Choropleth "${b.title}" area ${ar.area_id} ("${a.name}") references unknown claim ${ar.claim_id}.`);
        else if (c.value == null) add(false, `Choropleth "${b.title}" area ${ar.area_id} ("${a.name}") references claim ${ar.claim_id} whose value is unavailable (null) — drop the area or use a claim with a value.`);
        else add(true, `Choropleth area ${ar.area_id} resolves to ${a.name}, shaded by claim ${ar.claim_id}.`);
      }
    }
  }

  // 3) No ungrounded numbers in ANY user-visible string. Prose may carry numbers
  //    only as {{cN}} claim tokens. Exhibit "chrome" — titles, chart point labels,
  //    table text cells, map marker labels, source notes — has NO token resolution,
  //    so it must carry no figures at all (years, small bare counts, and tool-given
  //    names are fine, same allowances as prose).
  const allowedNames = [...new Set([...locations.map((l) => l.name), ...areas.map((a) => a.name)].filter(Boolean))]
    .sort((a, b) => b.length - a.length); // longest first so partial overlaps strip cleanly; area names like "ZCTA 31313" are tool truth
  const proseSources = [["summary", composed.summary], ...composed.blocks
    .filter((b) => b.type === "text" || b.type === "callout")
    .map((b) => [b.type, b.text])];
  for (const [where, text] of proseSources) {
    const stray = strayNumbers(text, allowedNames);
    if (stray.length) add(false, `${where} contains ungrounded number(s): ${stray.join(", ")} — numbers must be claim tokens {{...}}.`);
  }
  // data_gaps render verbatim too (no {{token}} resolution), so an ungrounded FIGURE
  // here — "median rent (~$1,150) was not available" — would ship under "Verified".
  // Scan them, but fail only on genuine figures (currency/percent/decimal/magnitude),
  // not on bare identifiers a gap may legitimately name (a ZIP/ZCTA, a small count).
  const figureLike = (tok) => /[$%]/.test(tok) || /\d[.,]\d/.test(tok) || /[KkMmBb]$/.test(tok);
  (composed.data_gaps || []).forEach((g, i) => {
    const stray = strayNumbers(g, allowedNames).filter(figureLike);
    if (stray.length) add(false, `data_gap[${i}] states an ungrounded figure: ${stray.join(", ")} — describe what's missing without a number (a data gap isn't claim-bound), or state the figure as a claim instead.`);
  });
  const chromeSources = [];
  for (const b of composed.blocks) {
    const name = b.title ? `${b.type} "${b.title}"` : `a ${b.type} block`;
    if (b.title) chromeSources.push([`${name} — title`, b.title]);
    if (b.source_note) chromeSources.push([`${name} — source_note`, b.source_note]);
    if (b.type === "chart") {
      for (const p of b.points || []) { if (p.label) chromeSources.push([`${name} — point label "${p.label}"`, p.label]); }
      for (const sn of new Set((b.points || []).map((p) => p.series).filter(Boolean))) chromeSources.push([`${name} — series name "${sn}"`, sn]); // legend text is user-visible
      // Axis/column descriptors (used as CSV headers) are descriptive labels, not data.
      for (const k of ["x_label", "series_label", "value_label"]) if (b[k]) chromeSources.push([`${name} — ${k} "${b[k]}"`, b[k]]);
    }
    if (b.type === "table") {
      for (const col of b.columns || []) if (col) chromeSources.push([`${name} — column header "${col}"`, col]); // headers render verbatim, like cells
      for (const row of b.rows || []) for (const cell of row || []) { if (cell?.text) chromeSources.push([`${name} — text cell "${cell.text}"`, cell.text]); }
    }
    if (b.type === "map") for (const mk of b.markers || []) { if (mk.label) chromeSources.push([`${name} — marker label "${mk.label}"`, mk.label]); }
    if (b.type === "choropleth") for (const ar of b.areas || []) { if (ar.label) chromeSources.push([`${name} — area label "${ar.label}"`, ar.label]); }
  }
  for (const [where, text] of chromeSources) {
    const stray = strayNumbers(text, allowedNames);
    if (stray.length)
      add(
        false,
        `${where} contains figure(s) with no claim binding: ${stray.join(", ")} — titles, labels, and source notes can't resolve {{claim}} tokens, so keep them descriptive (a tool-given place name is fine verbatim) and state the figure as a claim in prose, a chart, or a table.`,
      );
  }

  const failures = checks.filter((c) => !c.ok);
  return {
    status: failures.length === 0 ? "verified" : "failed",
    checks,
    failures,
    unsupported: failures.map((f) => f.msg),
  };
}
