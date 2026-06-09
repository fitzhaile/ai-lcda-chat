// Calibration tool (not part of the dataset pipeline).
// Fetches one or more pages and prints title, cleaned text, and the structured
// links that matter (employer/park detail pages, PDF flyers) so parser selectors
// can be written against the real markup.
//
//   node scraper/inspect.mjs <url> [url2 ...]

import { fetchText } from "./lib/http.mjs";
import * as H from "./lib/html.mjs";
import { createLogger } from "./lib/log.mjs";

const urls = process.argv.slice(2);
if (urls.length === 0) {
  console.error("Usage: node scraper/inspect.mjs <url> [url2 ...]");
  process.exit(1);
}

const log = createLogger();
const TEXT_PREVIEW = Number(process.env.PREVIEW ?? 3000);

for (const url of urls) {
  const r = await fetchText(url, { log });
  if (!r.ok) {
    log.error(`Could not fetch ${url}: ${r.error}`);
    continue;
  }
  const $ = H.load(r.text);
  console.log("\n================================================================");
  console.log("URL:   ", url);
  console.log("TITLE: ", H.getTitle($));

  const text = H.extractMainText($);
  console.log(`WORDS: ${H.wordCount(text)}`);
  console.log("\n--- CLEANED TEXT (preview) ---");
  console.log(text.slice(0, TEXT_PREVIEW));

  console.log("\n--- STRUCTURED LINKS ---");
  const seen = new Set();
  $("a[href]").each((_, el) => {
    const href = ($(el).attr("href") || "").trim();
    const t = $(el).text().trim().replace(/\s+/g, " ");
    if (!href || !/comegrow\.global/.test(href)) return;
    if (!/industry|featured-property|property-|\/dl-|team-showcase|flyer|\.pdf/i.test(href)) return;
    const key = href + "|" + t;
    if (seen.has(key)) return;
    seen.add(key);
    console.log(`  [${t || "(no text)"}] -> ${href}`);
  });
}
