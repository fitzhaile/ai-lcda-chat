// Number & unit formatting for charts and tables. Presentation-grade: dollars,
// percentages, thousands separators, and compact K/M/B/T for axis ticks and
// large value labels.

function trim1(x) {
  return (Math.round(x * 10) / 10).toString().replace(/\.0$/, "");
}
function trim2(x) {
  return (Math.round(x * 100) / 100).toString().replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

export function withCommas(n) {
  const r = Math.round(n * 100) / 100;
  return r.toLocaleString("en-US");
}

export function compactNumber(n) {
  const abs = Math.abs(n);
  if (abs >= 1e12) return trim2(n / 1e12) + "T";
  if (abs >= 1e9) return trim2(n / 1e9) + "B";
  if (abs >= 1e6) return trim2(n / 1e6) + "M";
  if (abs >= 1e3) return trim1(n / 1e3) + "K";
  return trim1(n); // one decimal so non-integer axis ticks (2.5, 0.25) read correctly instead of rounding to a wrong/duplicate integer
}

// Word units that read naturally appended to a number ("1,700 employees").
const WORD_UNITS = new Set(["employees", "people", "acres", "minutes", "jobs", "people/year"]);

export function formatValue(value, unit, { compact = false } = {}) {
  if (value == null || Number.isNaN(value)) return "—";

  if (unit === "%") return `${trim1(value)}%`;

  if (unit === "$") {
    const sign = value < 0 ? "-" : ""; // sign BEFORE the $ — "-$500" / "-$1.5K", never "$-500"
    const v = Math.abs(value);
    if (compact) {
      if (v >= 1e12) return `${sign}$${trim2(v / 1e12)}T`;
      if (v >= 1e9) return `${sign}$${trim2(v / 1e9)}B`;
      if (v >= 1e6) return `${sign}$${trim2(v / 1e6)}M`;
      if (v >= 1e3) return `${sign}$${trim1(v / 1e3)}K`;
    }
    return `${sign}$${withCommas(v)}`;
  }

  const num = compact ? compactNumber(value) : withCommas(value);
  if (!unit) return num;
  return WORD_UNITS.has(unit) ? `${num} ${unit}` : `${num} ${unit}`;
}

// "Nice" axis maximum and evenly-spaced ticks.
export function niceMax(max) {
  if (max <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(max)));
  const n = max / pow;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return nice * pow;
}

export function ticks(max, count = 4) {
  const top = niceMax(max);
  const step = top / count;
  return Array.from({ length: count + 1 }, (_, i) => step * i);
}
