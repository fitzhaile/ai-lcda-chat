// Parser for /major-industries/ — the major employers list.
//
// Each company renders as:
//   Company Website
//   <Company Name>
//   Arrived: <YYYY>, Employs <N>
//   Read more about ...            (optional)
// grouped under "Manufacturing" and "Distribution & Logistics" headers.
//
// We anchor on the "Arrived: …, Employs …" line; the company name is the line
// directly above it, and the sector is the most recent group header seen.

import { extractMainText, trimFooter } from "../lib/html.mjs";
import { parseNumber } from "../lib/parse-values.mjs";

const ARRIVED_RE = /^Arrived:\s*(\d{4}),\s*Employs\s*([\d,]+)/i;

export function parseEmployers($, { url, provenance }) {
  const lines = trimFooter(extractMainText($)).split("\n").map((l) => l.trim());
  let sector;
  const employers = [];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^Manufacturing$/i.test(l)) {
      sector = "Manufacturing";
      continue;
    }
    if (/^Distribution\s*&\s*Logistics$/i.test(l)) {
      sector = "Distribution & Logistics";
      continue;
    }
    const m = l.match(ARRIVED_RE);
    if (!m) continue;

    const name = (lines[i - 1] || "").trim();
    if (!name || /^Company Website$/i.test(name) || /^(Manufacturing|Distribution)/i.test(name)) {
      continue;
    }
    employers.push({
      name,
      sector,
      employees: { raw: m[2], value: parseNumber(m[2]), unit: "employees" },
      year_arrived: parseInt(m[1], 10),
      provenance,
    });
  }
  return employers;
}
