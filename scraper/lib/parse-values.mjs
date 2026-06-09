// Value-parsing helpers shared by the entity parsers.
//
// Accuracy rule: never invent a precise number. When a published figure is a
// range or is otherwise ambiguous, we keep the exact text in `raw` and leave the
// numeric `value` null, so nothing downstream can chart or compare a made-up point.

const MAGNITUDE = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
};

export function slugify(s) {
  return String(s)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

/** Parse the first number in a string, honoring magnitude words (e.g. "4.060 Billion"). */
export function parseNumber(str) {
  if (str == null) return null;
  const cleaned = String(str).replace(/,/g, "");
  const m = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  let val = parseFloat(m[0]);
  const mag = cleaned.match(/\b(thousand|million|billion|trillion)\b/i);
  if (mag) {
    val *= MAGNITUDE[mag[1].toLowerCase()];
    val = Math.round(val); // kill float error: 4.060 * 1e9 -> 4060000000, not 4059999999.9999995
  }
  return val;
}

// Hedge words mean the published figure is approximate. We keep the exact text
// but refuse to attach a precise numeric value the source never actually claimed.
const HEDGE_RE =
  /\b(nearly|about|approx(?:imately)?|around|roughly|over|under|more than|less than|at least|up to|~)\b/i;

export function hasHedge(str) {
  return HEDGE_RE.test(String(str ?? ""));
}

// A true numeric range such as "3,600 – 4,800" or "15,000 – 20,000".
// Uses en/em dash specifically so it never trips on "I-95" or "U.S. Hwy 84".
const RANGE_RE = /\d[\d,.]*\s*[–—]\s*\d/;

export function isRange(str) {
  return RANGE_RE.test(String(str));
}

/**
 * Build a Measure { raw, value, unit }. Ranges/ambiguous text → value null.
 */
export function toMeasure(raw, { unit } = {}) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  let detectedUnit = unit;
  if (!detectedUnit) {
    if (/%/.test(trimmed)) detectedUnit = "%";
    else if (/\$/.test(trimmed)) detectedUnit = "$";
  }
  const value = isRange(trimmed) ? null : parseNumber(trimmed);
  return { raw: trimmed, value, unit: detectedUnit };
}
