// Parser for /industrial-parks/ — the five Liberty County industrial parks.
//
// Each park renders as a labeled block:
//   <PARK NAME>
//   Download <abbr> Flyer            (optional)
//   Certified: <text>                (optional)
//   Size: <total> acres, <available>
//   Location: (<lat>, <lng>) <highway text>
//   Proximity: <n> minutes to Port of Savannah, <m> minutes to ... Airport
//   Utilities: <text>
//   Occupants: <comma list>
//   Owner(s): <text>
//
// We anchor on the "Location:" line (every park has coordinates) and read the
// name as the nearest non-label line above it.

import { extractMainText, trimFooter } from "../lib/html.mjs";
import { slugify, parseNumber, hasHedge } from "../lib/parse-values.mjs";

const FIELD_RE = /^(Size|Location|Proximity|Utilities|Occupants?|Owners?|Certified)\s*:/i;
const isLabelLine = (l) =>
  FIELD_RE.test(l) || /^Download\b/i.test(l) || /Flyer$/i.test(l);

function field(block, label) {
  const re = new RegExp(`^${label}\\s*:\\s*(.*)$`, "i");
  for (const l of block) {
    const m = l.match(re);
    if (m) return m[1].trim();
  }
  return undefined;
}

function acresMeasure(part) {
  if (!part) return null;
  const raw = part.trim();
  const m = raw.match(/([\d,]+)\s*acres?/i); // the number attached to "acres"
  let value = m ? parseNumber(m[1]) : parseNumber(raw);
  if (hasHedge(raw)) value = null; // e.g. "built out", "nearly 600"
  return { raw, value, unit: "acres" };
}

function availableMeasure(part) {
  if (!part) return null;
  const raw = part.trim();
  const m = raw.match(/([\d,]+)/);
  let value = m ? parseNumber(m[1]) : null;
  if (hasHedge(raw)) value = null;
  return { raw, value, unit: "acres" };
}

function flyerLinks($) {
  const flyers = {};
  $("a[href$='.pdf']").each((_, el) => {
    const t = $(el).text().trim();
    const href = $(el).attr("href");
    const m = t.match(/Download\s+([A-Za-z]+)\s+Flyer/i);
    if (m && href) flyers[m[1].toUpperCase()] = href;
  });
  return flyers;
}

function flyerFor(name, flyers) {
  const n = name.toUpperCase();
  if (n.includes("TRADEPORT EAST")) return flyers.TPE;
  if (n.includes("TRADEPORT WEST")) return flyers.TPW;
  if (n.includes("MIDWAY")) return flyers.MIP;
  if (n.includes("HINESVILLE")) return flyers.HTP;
  return undefined;
}

function buildPark(name, block, { url, provenance, flyer }) {
  const sizeStr = field(block, "Size");
  let acreage_total = null;
  let acreage_available = null;
  if (sizeStr) {
    // Split total vs. available at the clause boundary, NOT the first comma —
    // the first comma is often the thousands separator (e.g. "1,843 acres").
    const m = sizeStr.match(/^(.*?\bacres?\b)\s*,?\s*(.*)$/i);
    const totalPart = m ? m[1] : sizeStr;
    const availPart = m ? m[2] : "";
    acreage_total = acresMeasure(totalPart);
    acreage_available = availPart.trim() ? availableMeasure(availPart) : null;
  }

  const locStr = field(block, "Location");
  let coordinates = null;
  let highway_access;
  if (locStr) {
    const cm = locStr.match(/\(\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*\)/);
    if (cm) coordinates = { lat: parseFloat(cm[1]), lng: parseFloat(cm[2]) };
    highway_access =
      locStr.replace(/\(\s*-?\d+\.\d+\s*,\s*-?\d+\.\d+\s*\)\s*/, "").trim() || undefined;
  }

  const proxStr = field(block, "Proximity");
  let drive_time_port = null;
  let drive_time_airport = null;
  if (proxStr) {
    const p = proxStr.match(/(\d+)\s*minutes?\s+to\s+(?:the\s+)?Port of Savannah/i);
    if (p) drive_time_port = { raw: `${p[1]} minutes`, value: parseNumber(p[1]), unit: "minutes" };
    const a = proxStr.match(/(\d+)\s*minutes?\s+to\s+[^,]*Airport/i);
    if (a) drive_time_airport = { raw: `${a[1]} minutes`, value: parseNumber(a[1]), unit: "minutes" };
  }

  const occStr = field(block, "Occupants") || field(block, "Occupant");
  const occupants = occStr
    ? occStr.split(",").map((s) => s.trim()).filter(Boolean)
    : [];

  const utilities = field(block, "Utilities");
  const owner = field(block, "Owner") || field(block, "Owners");
  const descParts = [];
  if (utilities) descParts.push(`Utilities: ${utilities}`);
  if (owner) descParts.push(`Owner: ${owner}`);

  return {
    id: slugify(name),
    name,
    url,
    coordinates,
    acreage_total,
    acreage_available,
    highway_access,
    drive_time_port,
    drive_time_airport,
    certification: field(block, "Certified"),
    occupants,
    flyer_url: flyer,
    description: descParts.length ? descParts.join(" • ") : undefined,
    provenance,
  };
}

export function parseParks($, { url, provenance }) {
  const lines = trimFooter(extractMainText($)).split("\n");
  const flyers = flyerLinks($);

  const locIdx = [];
  lines.forEach((l, i) => {
    if (/^Location\s*:/i.test(l)) locIdx.push(i);
  });

  const nameIdxFor = (li) => {
    let j = li - 1;
    while (j >= 0 && (isLabelLine(lines[j]) || lines[j] === "")) j--;
    return j;
  };

  const parks = [];
  for (let k = 0; k < locIdx.length; k++) {
    const nameIdx = nameIdxFor(locIdx[k]);
    if (nameIdx < 0) continue;
    const name = lines[nameIdx].trim();
    const nextNameIdx = k + 1 < locIdx.length ? nameIdxFor(locIdx[k + 1]) : lines.length;
    const block = lines.slice(nameIdx + 1, nextNameIdx);
    parks.push(buildPark(name, block, { url, provenance, flyer: flyerFor(name, flyers) }));
  }
  return parks;
}
