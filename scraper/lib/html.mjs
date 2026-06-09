// HTML / XML helpers built on cheerio.
//
// The LCDA site is WordPress + Divi: content is server-rendered but wrapped in
// deeply nested builder markup, with "counter" widgets that print their value
// twice. These helpers isolate the real content region and produce clean,
// de-duplicated text that downstream parsers (and the AI) can rely on.

import * as cheerio from "cheerio";
import { createHash } from "node:crypto";

export function load(html) {
  return cheerio.load(html);
}

export function loadXml(xml) {
  return cheerio.load(xml, { xmlMode: true });
}

export function sha1(str) {
  return createHash("sha1").update(str).digest("hex");
}

const SITE_SUFFIXES = [
  / [-|–]\s*Liberty County Development Authority.*$/i,
  / [-|–]\s*ComeGrow.*$/i,
  / [-|–]\s*Come Grow.*$/i,
];

export function getTitle($) {
  let t =
    $('meta[property="og:title"]').attr("content") ||
    $("title").first().text() ||
    $("h1").first().text() ||
    "";
  t = t.trim();
  for (const re of SITE_SUFFIXES) t = t.replace(re, "");
  return t.trim();
}

export function getJsonLd($) {
  const out = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text();
    try {
      out.push(JSON.parse(raw));
    } catch {
      /* ignore malformed JSON-LD */
    }
  });
  return out;
}

// Chrome/structural elements that never contain page facts.
const STRIP_SELECTORS = [
  "script",
  "style",
  "noscript",
  "iframe",
  "svg",
  "header",
  "footer",
  "nav",
  "form",
  "#main-header",
  "#top-header",
  "#main-footer",
  ".et_pb_menu",
  ".et_pb_fullwidth_menu",
  ".et-l--header",
  ".et-l--footer",
  ".gtranslate_wrapper",
  ".et_pb_social_media_follow",
  "#et-info",
  ".et_search_form_container",
];

/**
 * Cleaned, de-duplicated visible text of the main content region.
 * Block-level tags are turned into line breaks before text extraction so the
 * output reads like the page, and Divi's doubled counter values collapse to one.
 */
export function extractMainText($) {
  const $$ = cheerio.load($.html()); // operate on a copy
  for (const sel of STRIP_SELECTORS) $$(sel).remove();

  const region = $$("#main-content").length
    ? $$("#main-content")
    : $$("#et-main-area").length
      ? $$("#et-main-area")
      : $$("main").length
        ? $$("main")
        : $$("body");

  let html = region.html() || "";
  html = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|td|section|article|blockquote)>/gi, "$&\n");

  const text = cheerio.load(`<div>${html}</div>`)("div").first().text();
  return cleanText(text);
}

/** Normalize whitespace and drop consecutive duplicate lines. */
export function cleanText(str) {
  const lines = str
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .filter((l) => l.length > 0);

  const out = [];
  for (const l of lines) if (out[out.length - 1] !== l) out.push(l);
  return out.join("\n");
}

export function wordCount(str) {
  const m = str.trim().match(/\S+/g);
  return m ? m.length : 0;
}

// The Divi footer (LCDA address block) leaks into the content region on most
// pages, and an inline section-nav line ("… Menu") can appear anywhere in the
// body. We cut the document at the address block (a reliable end-of-content
// marker) and strip the stray menu lines as noise — but we do NOT cut at a menu
// line, because on some pages (e.g. Major Industries) it sits *before* the real
// content and cutting there would delete it.
const FOOTER_MENU_RE =
  /^(Site Selection|Business Climate|Business Resources|About Us?|Utilities|Contact)\s+Menu$/i;

export function trimFooter(text) {
  const lines = text.split("\n");

  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (
      lines[i].trim() === "Liberty County" &&
      /Development Authority/i.test((lines[i + 1] || "").trim())
    ) {
      cut = i;
      break;
    }
  }

  return lines
    .slice(0, cut)
    .filter((l) => !FOOTER_MENU_RE.test(l.trim()))
    .join("\n")
    .trim();
}
