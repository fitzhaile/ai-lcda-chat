// One-off migration: fold any pending WAL into app.db and switch the database
// from WAL journaling to DELETE (rollback) journaling.
//
// Why: chats created in the dev server were living in app.db-wal and were lost
// when the server was killed without a clean checkpoint. DELETE mode fsyncs each
// commit straight into app.db, so there is no separate WAL file to lose on a
// restart (every Render redeploy is a restart). This script makes the on-disk
// file match the new app behavior in lib/db/index.mjs.
//
// Safe to re-run: if the DB is already in DELETE mode with no WAL, it just
// reports the current state and exits.

import Database from "better-sqlite3";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_PATH = join(DATA_DIR, "app.db");

function fileNote(path) {
  return existsSync(path) ? `present (${statSync(path).size} bytes)` : "absent";
}

console.log(`\n[migrate] Opening ${DB_PATH}`);
console.log(`[migrate] Before: app.db-wal ${fileNote(DB_PATH + "-wal")}, app.db-shm ${fileNote(DB_PATH + "-shm")}`);

const db = new Database(DB_PATH);

const modeBefore = db.pragma("journal_mode", { simple: true });
// On a schema-less app.db (a fresh DATA_DIR), the chats table doesn't exist yet — say so
// plainly and exit instead of crashing with a raw "no such table: chats".
if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chats'").get()) {
  console.log(`[migrate] No 'chats' table yet — this app.db hasn't been initialized. Start the app once (npm run dev / start) to create the schema, then re-run this migration.`);
  db.close();
  process.exit(0);
}
const countBefore = db.prepare("SELECT COUNT(*) AS n FROM chats").get().n;
console.log(`[migrate] Current journal mode: ${modeBefore}`);
console.log(`[migrate] Chats visible before migration: ${countBefore}`);

// Fold every committed WAL frame into the main database file. TRUNCATE also
// zeroes out the -wal file so nothing is left behind to recover from.
const cp = db.pragma("wal_checkpoint(TRUNCATE)");
console.log(`[migrate] Checkpoint result (busy, log, checkpointed): ${JSON.stringify(cp)}`);

// Switch journaling mode. Leaving WAL mode triggers a final checkpoint and then
// deletes the -wal/-shm sidecar files.
const modeAfter = db.pragma("journal_mode = DELETE", { simple: true });
db.pragma("synchronous = FULL");
console.log(`[migrate] New journal mode: ${modeAfter}`);

const rows = db.prepare("SELECT title, created_at FROM chats ORDER BY updated_at DESC").all();
console.log(`[migrate] Chats visible after migration: ${rows.length}`);
for (const r of rows) console.log(`           • ${r.title}`);

db.close();

console.log(`[migrate] After: app.db-wal ${fileNote(DB_PATH + "-wal")}, app.db-shm ${fileNote(DB_PATH + "-shm")}`);

if (rows.length === countBefore && modeAfter.toLowerCase() === "delete") {
  console.log(`[migrate] SUCCESS — ${rows.length} chats preserved, database now in DELETE mode.\n`);
} else {
  console.log(`[migrate] WARNING — count changed (${countBefore} → ${rows.length}) or mode is "${modeAfter}". Review before restarting.\n`);
  process.exit(1);
}
