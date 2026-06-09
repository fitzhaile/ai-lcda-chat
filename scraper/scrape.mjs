// Orchestrates a full scrape of comegrow.global into an in-memory dataset object.
// Fetches each content page once, stores it as a document (with provenance), and
// runs the registered entity parsers on the pages that have them. Writes nothing —
// that is run.mjs's job, so this stays a pure, testable function.

import { discoverUrls } from "./lib/sitemap.mjs";
import { fetchText, politeDelay } from "./lib/http.mjs";
import * as H from "./lib/html.mjs";
import { runParsers, KNOWN_PARSER_PATHS, PATH_SECTION } from "./parsers/index.mjs";
import { parseContactFromText } from "./parsers/contact.mjs";
import { DATASET_VERSION } from "../lib/dataset/schema.mjs";

const SITE = "https://comegrow.global";
const SITEMAP_INDEX = `${SITE}/sitemap_index.xml`;

function pathOf(url) {
  try {
    const u = new URL(url);
    return u.pathname.endsWith("/") ? u.pathname : u.pathname + "/";
  } catch {
    return url;
  }
}

function matchesOnly(path, only) {
  if (!only || only.length === 0) return true;
  return only.includes(PATH_SECTION[path]);
}

export async function scrape({ log, limit, delayMs = 400, only = [] } = {}) {
  const retrievedAt = new Date().toISOString();
  const stats = { fetched: 0, failed: 0, documents: 0, parsed: {} };

  const discovered = await discoverUrls(SITEMAP_INDEX, { log, delayMs });
  let pageUrls = discovered.pages.map((p) => p.url);
  const lastmodByPath = new Map(discovered.pages.map((p) => [pathOf(p.url), p.lastmod]));

  if (!pageUrls.length) {
    log.error("No page URLs discovered — cannot build a dataset. Check the sitemap or network.");
    return { dataset: null, stats };
  }

  // Keep the known data pages even under --limit so a quick test still exercises
  // the entity extractors.
  if (limit && limit < pageUrls.length) {
    const known = pageUrls.filter((u) => KNOWN_PARSER_PATHS.includes(pathOf(u)));
    const rest = pageUrls.filter((u) => !KNOWN_PARSER_PATHS.includes(pathOf(u)));
    pageUrls = [...known, ...rest].slice(0, Math.max(limit, known.length));
    log.info(`--limit=${limit}: scraping ${pageUrls.length} pages (incl. ${known.length} known data pages).`);
  }

  log.step(`Fetching ${pageUrls.length} content pages…`);
  const documents = [];
  const collected = { parks: [], employers: [], indicators: [], staff: [] };
  let contact = null;
  const contactAcc = { organization: "Liberty County Development Authority" };
  let contactProvenance = null;

  for (const url of pageUrls) {
    await politeDelay(delayMs);
    const res = await fetchText(url, { log });
    if (!res.ok) {
      stats.failed++;
      log.skip(`Skipping ${url} — ${res.error}`);
      continue;
    }
    stats.fetched++;

    const $ = H.load(res.text);
    const path = pathOf(url);
    const fullText = H.extractMainText($);
    const text = H.trimFooter(fullText);
    const as_of = lastmodByPath.get(path);

    const provenance = {
      source: "LCDA website (comegrow.global)",
      source_url: url,
      as_of: as_of ? as_of.slice(0, 10) : undefined,
      retrieved_at: retrievedAt,
      sourced: false,
      note: "Content from the LCDA marketing website; figures are generally uncited.",
    };

    documents.push({
      url,
      title: H.getTitle($),
      text,
      word_count: H.wordCount(text),
      content_hash: H.sha1(text),
      provenance,
    });

    // Accumulate LCDA contact details from page footers until phone + email +
    // address are all present. The footer is identical site-wide, but some pages
    // render it only partially in extractable text, so we fill from several pages
    // rather than locking on the first.
    if (!contact) {
      const c = parseContactFromText(fullText);
      let updated = false;
      for (const k of ["phone", "email", "address"]) {
        if (!contactAcc[k] && c[k]) {
          contactAcc[k] = c[k];
          updated = true;
        }
      }
      if (updated && !contactProvenance) contactProvenance = provenance;
      if (contactAcc.phone && contactAcc.email && contactAcc.address) {
        contact = { ...contactAcc, staff: [], provenance: contactProvenance };
        log.ok(`Captured complete LCDA contact (${contact.phone}, ${contact.email}).`);
      }
    }

    if (KNOWN_PARSER_PATHS.includes(path) && matchesOnly(path, only)) {
      const contributions = runParsers(path, { $, url, provenance: { ...provenance } });
      for (const [section, items] of Object.entries(contributions)) {
        collected[section].push(...items);
        stats.parsed[section] = (stats.parsed[section] || 0) + items.length;
        log.ok(`Parsed ${items.length} ${section} from ${path}`);
      }
    }
  }

  stats.documents = documents.length;

  // If no single page exposed the full footer, use whatever we accumulated.
  if (!contact && (contactAcc.phone || contactAcc.email || contactAcc.address)) {
    contact = { ...contactAcc, staff: [], provenance: contactProvenance };
    log.warn("Contact assembled from multiple pages — no single page had the full footer in extractable text.");
  }
  if (contact) contact.staff = collected.staff;

  const dataset = {
    meta: {
      scraper_version: DATASET_VERSION,
      source_site: SITE,
      scraped_at: retrievedAt,
      page_count: documents.length,
      notes: [
        "Internal LCDA dataset scraped from comegrow.global (WordPress/Divi).",
        "Most economic statistics on the site are uncited and undated; flagged sourced:false.",
        "Park 'acreage_available' reflects the site's stated figures, which differ from the GIS tool's marketable-acreage numbers (GIS feed deferred to Phase 2).",
      ],
    },
    documents,
    parks: collected.parks,
    employers: collected.employers,
    indicators: collected.indicators,
    contact,
  };

  return { dataset, stats };
}
