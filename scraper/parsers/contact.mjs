// Parser for LCDA contact details and the staff roster.
//
// Staff render on /staff/ as: <Name> / <Title> / "Click on photo to read profile."
// Contact details live in the site footer present on every page.

import { extractMainText } from "../lib/html.mjs";

export function parseStaff($) {
  const lines = extractMainText($)
    .split("\n")
    .map((l) => l.trim());
  const staff = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^Click on photo to read profile/i.test(lines[i])) {
      const name = lines[i - 2];
      const title = lines[i - 1];
      if (name && title && !/^Click/i.test(name)) staff.push({ name, title });
    }
  }
  return staff;
}

/** Pull contact fields out of a page's full text (footer included). */
export function parseContactFromText(text) {
  const out = { organization: "Liberty County Development Authority" };

  const email = text.match(/([\w.+-]+@comegrow\.global)/i);
  if (email) out.email = email[1];

  const phone = text.match(/Phone:[ \t]*([\d().+\- \t]{7,}\d)/i); // [ \t] not \s — don't let the capture splice across a newline into the next line
  if (phone) out.phone = phone[1].replace(/\s+/g, " ").trim();

  const addr = text.match(/(\d+\s+[\w. ]*Oglethorpe[^\n]*)\n([A-Za-z .]+,\s*GA\s*\d{5})/i);
  if (addr) {
    const street = addr[1].trim().replace(/,\s*$/, ""); // drop trailing comma to avoid ",,"
    out.address = `${street}, ${addr[2].trim()}`;
  }

  return out;
}
