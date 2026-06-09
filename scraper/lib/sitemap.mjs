// Discover content URLs from the site's Yoast sitemap index.
//
// We only keep the buckets that hold facts (pages, posts, team bios) and skip
// taxonomy/author index sitemaps. Known junk/duplicate slugs are excluded so
// they never enter the dataset.

import { fetchText, politeDelay } from "./http.mjs";
import { loadXml } from "./html.mjs";

// Leftover/duplicate/system pages observed on the site that should never be
// treated as current facts.
const EXCLUDE_SLUGS = [
  "sample-page",
  "homepageold",
  "/1062-2",
  "demographic-dashboard-2-old",
  "/cart",
  "/checkout",
  "/my-account",
  "/thank-you",
];

function isExcluded(url) {
  const u = url.toLowerCase();
  return EXCLUDE_SLUGS.some((s) => u.includes(s));
}

/**
 * @returns {Promise<{ pages: {url:string,lastmod?:string}[], posts: {url:string,lastmod?:string}[], team: {url:string,lastmod?:string}[] }>}
 */
export async function discoverUrls(indexUrl, { log, delayMs = 400 } = {}) {
  log?.step(`Reading sitemap index: ${indexUrl}`);
  const idx = await fetchText(indexUrl, { log });
  const result = { pages: [], posts: [], team: [] };
  if (!idx.ok) {
    log?.error(`Could not read sitemap index (${idx.error}). No URLs discovered.`);
    return result;
  }

  const $idx = loadXml(idx.text);
  const childSitemaps = [];
  $idx("sitemap > loc").each((_, el) => childSitemaps.push($idx(el).text().trim()));
  log?.info(`Sitemap index lists ${childSitemaps.length} child sitemaps.`);

  for (const sm of childSitemaps) {
    const bucket = sm.includes("page-sitemap")
      ? "pages"
      : sm.includes("post-sitemap")
        ? "posts"
        : sm.includes("team")
          ? "team"
          : null;

    if (!bucket) {
      log?.skip(`Ignoring non-content sitemap: ${sm.split("/").pop()}`);
      continue;
    }

    await politeDelay(delayMs);
    const res = await fetchText(sm, { log });
    if (!res.ok) {
      log?.warn(`Skipping unreadable sitemap ${sm} (${res.error}).`);
      continue;
    }

    const $ = loadXml(res.text);
    let kept = 0;
    let skipped = 0;
    $("url").each((_, el) => {
      const url = $(el).find("loc").first().text().trim();
      const lastmod = $(el).find("lastmod").first().text().trim() || undefined;
      if (!url) return;
      if (isExcluded(url)) {
        skipped++;
        return;
      }
      result[bucket].push({ url, lastmod });
      kept++;
    });
    log?.info(`  ${bucket}: kept ${kept}, excluded ${skipped} (${sm.split("/").pop()})`);
  }

  return result;
}
