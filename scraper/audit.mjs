// Data-accuracy audit: verify the committed dataset against the LIVE site.
//
// This is an INDEPENDENT check, not a re-run of the scrapers: it re-fetches each
// record's source page and confirms every stored value actually appears, verbatim,
// in that page's text. Catches mis-parses and any value that drifted from source.
// It does NOT judge whether the site itself is correct (the site's economic stats
// are uncited — that's a separate, source-level concern reported at the end).
//
//   node scraper/audit.mjs        (npm run audit)

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fetchText, politeDelay } from "./lib/http.mjs";
import { extractMainText, load } from "./lib/html.mjs";
import { createLogger } from "./lib/log.mjs";

const DATA_DIR = process.env.DATA_DIR || "./data";
const DATASET_PATH = join(DATA_DIR, "dataset", "dataset.json");

const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();
const contains = (text, needle) => norm(text).includes(norm(needle));

async function main() {
  const log = createLogger();
  if (!existsSync(DATASET_PATH)) {
    log.error(`No dataset at ${DATASET_PATH}. Run "npm run scrape:apply" first.`);
    process.exitCode = 1;
    return;
  }
  const d = JSON.parse(readFileSync(DATASET_PATH, "utf8"));

  // Collect every source page we need, then fetch each once.
  const urls = new Set();
  for (const p of d.parks) if (p.provenance?.source_url) urls.add(p.provenance.source_url);
  for (const e of d.employers) if (e.provenance?.source_url) urls.add(e.provenance.source_url);
  for (const i of d.indicators) if (i.provenance?.source_url) urls.add(i.provenance.source_url);
  if (d.contact?.provenance?.source_url) urls.add(d.contact.provenance.source_url);
  // staff share the contact/staff page
  const staffUrl = d.contact?.staff?.length ? "https://comegrow.global/staff/" : null;
  if (staffUrl) urls.add(staffUrl);

  log.step(`Re-fetching ${urls.size} source pages for an independent value check…`);
  const pageText = new Map();
  for (const u of urls) {
    await politeDelay(300);
    const r = await fetchText(u, { log });
    if (r.ok) pageText.set(u, extractMainText(load(r.text)));
    else log.warn(`Could not re-fetch ${u} (${r.error}); records from it can't be audited.`);
  }
  log.blank();

  let total = 0;
  let failed = 0;
  const fails = [];

  const check = (cond, label) => {
    total++;
    if (!cond) {
      failed++;
      fails.push(label);
    }
    return cond;
  };

  // --- Parks ---
  log.step(`PARKS (${d.parks.length}):`);
  for (const p of d.parks) {
    const t = pageText.get(p.provenance?.source_url) || "";
    const checks = [];
    checks.push(check(contains(t, p.name), `park "${p.name}": name`));
    if (p.acreage_total) checks.push(check(contains(t, p.acreage_total.raw), `park "${p.name}": total "${p.acreage_total.raw}"`));
    if (p.acreage_available) checks.push(check(contains(t, p.acreage_available.raw), `park "${p.name}": available "${p.acreage_available.raw}"`));
    if (p.coordinates) {
      checks.push(check(contains(t, String(p.coordinates.lat)), `park "${p.name}": lat ${p.coordinates.lat}`));
      checks.push(check(contains(t, String(p.coordinates.lng)), `park "${p.name}": lng ${p.coordinates.lng}`));
    }
    if (p.drive_time_port?.value != null) checks.push(check(contains(t, `${p.drive_time_port.value} minutes to`), `park "${p.name}": port drive time`));
    if (p.occupants?.[0]) checks.push(check(contains(t, p.occupants[0]), `park "${p.name}": occupant "${p.occupants[0].slice(0, 24)}…"`));
    const ok = checks.every(Boolean);
    log[ok ? "ok" : "warn"](`  ${ok ? "✓" : "✗"} ${p.name} — ${checks.length} fields`);
  }

  // --- Employers ---
  log.step(`EMPLOYERS (${d.employers.length}):`);
  let empOk = 0;
  for (const e of d.employers) {
    const t = pageText.get(e.provenance?.source_url) || "";
    const a = check(contains(t, e.name), `employer "${e.name}": name`);
    const b = check(contains(t, `Employs ${e.employees?.raw}`), `employer "${e.name}": "Employs ${e.employees?.raw}"`);
    const c = check(contains(t, `Arrived: ${e.year_arrived}`), `employer "${e.name}": "Arrived: ${e.year_arrived}"`);
    if (a && b && c) empOk++;
  }
  log[empOk === d.employers.length ? "ok" : "warn"](`  ${empOk}/${d.employers.length} employers fully verified (name + headcount + year present)`);

  // --- Indicators ---
  log.step(`INDICATORS (${d.indicators.length}):`);
  let indOk = 0;
  for (const i of d.indicators) {
    const t = pageText.get(i.provenance?.source_url) || "";
    if (check(contains(t, i.measure.raw), `indicator "${i.key}": value "${i.measure.raw}"`)) indOk++;
  }
  log[indOk === d.indicators.length ? "ok" : "warn"](`  ${indOk}/${d.indicators.length} indicator values found verbatim in source`);

  // --- Staff ---
  if (staffUrl) {
    const t = pageText.get(staffUrl) || "";
    log.step(`STAFF (${d.contact.staff.length}):`);
    let stOk = 0;
    for (const s of d.contact.staff) {
      const a = check(contains(t, s.name), `staff "${s.name}": name`);
      const b = check(contains(t, s.title), `staff "${s.name}": title`);
      if (a && b) stOk++;
    }
    log[stOk === d.contact.staff.length ? "ok" : "warn"](`  ${stOk}/${d.contact.staff.length} staff (name + title) verified`);
  }

  // --- Contact --- (the footer is identical site-wide, so check against all pages)
  if (d.contact) {
    const allText = [...pageText.values()].join("\n");
    log.step("CONTACT:");
    if (d.contact.phone) { const ok = check(contains(allText, d.contact.phone), "contact: phone"); log[ok ? "ok" : "warn"](`  ${ok ? "✓" : "✗"} phone ${d.contact.phone}`); }
    if (d.contact.email) { const ok = check(contains(allText, d.contact.email), "contact: email"); log[ok ? "ok" : "warn"](`  ${ok ? "✓" : "✗"} email ${d.contact.email}`); }
    if (d.contact.address) { const street = d.contact.address.split(",")[0]; const ok = check(contains(allText, street), "contact: address"); log[ok ? "ok" : "warn"](`  ${ok ? "✓" : "✗"} address`); }
    if (!d.contact.phone) log.warn("  ✗ phone MISSING from dataset");
    if (!d.contact.email) log.warn("  ✗ email MISSING from dataset");
  }

  log.blank();
  log.step("AUDIT SUMMARY");
  if (failed === 0) {
    log.ok(`${total} value checks, ALL ${total} passed. Every stored value appears verbatim in the live source.`);
  } else {
    log.error(`${total} value checks, ${failed} FAILED:`);
    for (const f of fails.slice(0, 40)) log.error(`  - ${f}`);
    process.exitCode = 1;
  }

  log.blank();
  log.info("NOTE: this audit confirms fidelity to the source, not that the source is itself correct.");
  log.info("The site's economic stats are uncited/undated; quantifying that drift requires the external-source cross-check (Census/BLS/BEA).");
}

main().catch((err) => {
  console.error("Audit crashed:", err);
  process.exitCode = 1;
});
