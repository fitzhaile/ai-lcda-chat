// Inventory candidate INFOGRAPHICS on comegrow.global: re-fetch every crawled page,
// extract every content image, map image -> pages, drop site-chrome (images that
// appear on many pages), and flag data-bearing candidates by filename/page topic.
// Read-only recon. Run: node scripts/inventory-images.mjs

import { readFileSync, writeFileSync } from "node:fs";

const d = JSON.parse(readFileSync("data/dataset/dataset.json", "utf8"));
const pages = (d.documents || []).map((x) => x.url).filter(Boolean);
const UA = { headers: { "User-Agent": "LCDA-QA-Recon/0.1 (+https://comegrow.global)" } };

// strip thumbnail size suffix so image-300x200.jpg -> image.jpg
const norm = (u) => u.replace(/^https?:\/\/comegrow\.global/i, "").replace(/-\d+x\d+(\.\w+)$/i, "$1");
const IMG_RE = /(?:https?:\/\/comegrow\.global)?\/wp-content\/uploads\/[^\s"')]+?\.(?:jpe?g|png|gif|webp|svg)/gi;
const INFOG_KW = /(tax|credit|incentiv|zone|opportunit|workforce|labor|labour|employ|wage|salary|income|demograph|populat|educat|school|degree|gdp|econom|cost|living|port|logistic|drive|distance|proximit|climate|weather|utilit|water|sewer|power|broadband|military|fort|stewart|\bdata\b|chart|graph|stat|infograph|\bmap\b|grad|ready|permit|commute|transport)/i;

const imgPages = new Map(); // normUrl -> Set(pages)
let fetched = 0;
for (const url of pages) {
  try {
    const res = await fetch(url, UA);
    if (!res.ok) continue;
    const html = await res.text();
    const found = new Set((html.match(IMG_RE) || []).map(norm));
    for (const im of found) {
      if (!imgPages.has(im)) imgPages.set(im, new Set());
      imgPages.get(im).add(url.replace("https://comegrow.global", "") || "/");
    }
    fetched++;
  } catch {}
}

const all = [...imgPages.entries()].map(([img, set]) => ({ img, pages: [...set], n: set.size }));
const CHROME = 12; // images on >= this many pages are header/footer/logo chrome
const chrome = all.filter((x) => x.n >= CHROME);
const candidates = all.filter((x) => x.n < CHROME);
const flagged = candidates.filter((x) => INFOG_KW.test(x.img));

console.log(`Fetched ${fetched}/${pages.length} pages. Unique content images: ${all.length} (chrome dropped: ${chrome.length}, candidates: ${candidates.length}).`);
console.log(`\n=== ${flagged.length} candidates whose FILENAME suggests data (likely infographics) ===`);
for (const c of flagged.sort((a, b) => a.n - b.n)) console.log(`  ${c.img.replace("/wp-content/uploads/", "")}   [on ${c.n}: ${c.pages.slice(0, 3).join(", ")}]`);

const others = candidates.filter((x) => !INFOG_KW.test(x.img));
console.log(`\n=== ${others.length} other content images (review for un-named infographics) ===`);
for (const c of others.sort((a, b) => a.n - b.n).slice(0, 60)) console.log(`  ${c.img.replace("/wp-content/uploads/", "")}   [on ${c.n}: ${c.pages.slice(0, 2).join(", ")}]`);

writeFileSync("scripts/.image-inventory.json", JSON.stringify({ candidates, chrome: chrome.map((c) => c.img) }, null, 2));
console.log(`\n(full candidate map -> scripts/.image-inventory.json)`);
