// First-boot data seeding for deployment (Render) — runs as npm `prestart`,
// so it fires before `npm start` (production) and NOT before `npm run dev`.
//
// Why this exists: the four dataset files the app reads
// (dataset.json + gis-properties.json + esri-area-data.json + infographic-facts.json)
// live under DATA_DIR, which is git-ignored and starts EMPTY on a fresh Render
// disk. `scrape:apply` only regenerates dataset.json; the other three are derived
// from local captures that can't be rebuilt on the server. So we ship copies in
// the git-tracked seed/dataset/ and copy them onto the disk on first boot.
//
// COPY-IF-ABSENT ONLY: a file already on the disk is never overwritten. That keeps
// a later `scrape:apply` refresh of dataset.json, any operator overrides, and the
// runtime chat DB / spend ledger intact across redeploys. The seed only fills gaps.
//
// Idempotent and safe to run every boot. Logs in plain English what it did and why.

import { readdirSync, existsSync, copyFileSync, mkdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const seedDir = join(here, "..", "seed", "dataset");
const targetDir = join(process.env.DATA_DIR || "./data", "dataset");

function main() {
  if (!existsSync(seedDir)) {
    console.log(`[seed] No seed directory at ${seedDir} — nothing to seed. (This is fine if the app ships no bundled data.)`);
    return;
  }
  const files = readdirSync(seedDir).filter((f) => f.endsWith(".json"));
  if (!files.length) {
    console.log(`[seed] Seed directory ${seedDir} has no .json files — nothing to seed.`);
    return;
  }

  mkdirSync(targetDir, { recursive: true });
  let copied = 0,
    kept = 0;
  for (const f of files) {
    const dest = join(targetDir, f);
    if (existsSync(dest)) {
      kept++;
      console.log(`[seed] Kept existing ${f} on the data disk — not overwriting (scrape refreshes and operator edits stay intact).`);
      continue;
    }
    copyFileSync(join(seedDir, f), dest);
    copied++;
    console.log(`[seed] Seeded ${f} (${statSync(dest).size} bytes) — the data disk did not have it yet.`);
  }
  console.log(
    `[seed] Done: ${copied} file(s) seeded, ${kept} kept. Data dir: ${targetDir}. ` +
      (copied
        ? "Fresh disk — bundled data is now in place; run `npm run scrape:apply` to refresh dataset.json from the live site when you want."
        : "Disk already had everything — no changes."),
  );
}

try {
  main();
} catch (e) {
  // Never block startup on a seeding hiccup: the app degrades gracefully when a
  // data file is absent, so a seed failure must not take the whole service down.
  console.error(`[seed] Seeding hit a problem (continuing startup anyway): ${e.message}. Check that DATA_DIR is writable and seed/dataset/ shipped with the build.`);
}
