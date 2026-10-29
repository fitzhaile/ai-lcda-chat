// SQLite store for chats, messages, and share URLs.
//
// The DB lives in DATA_DIR/app.db (a Render persistent disk in production). The
// connection is a singleton cached on globalThis so Next.js hot-reload doesn't
// open a new handle on every change. Schema is created on first open and logged
// in plain English.

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { randomUUID, randomBytes } from "node:crypto";

const DATA_DIR = process.env.DATA_DIR || "./data";
const DB_PATH = join(DATA_DIR, "app.db");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  share_id   TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id         TEXT PRIMARY KEY,
  chat_id    TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content    TEXT NOT NULL,          -- user: question text; assistant: JSON of the verified answer
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages (chat_id, seq);
-- Cosmetic, user-chosen styling for one chart (a chart block inside an assistant
-- message's verified answer). Kept SEPARATE from the answer JSON on purpose: the
-- answer is the accuracy-gated system of record and must not carry display state.
-- A chart is identified by (message_id, block_index) — block_index is the chart's
-- position in answer.blocks, which is fixed once the verified answer is stored.
-- ON DELETE CASCADE so styling disappears with its message (and thus its chat).
CREATE TABLE IF NOT EXISTS chart_styles (
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  block_index INTEGER NOT NULL,
  style       TEXT NOT NULL,          -- JSON: { palette?, xAxisFontSize?, yAxisFontSize?, multiColorBars?, barThickness? }
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (message_id, block_index)
);
`;

function open() {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH);
  // Durability over concurrency: this is a single-writer server app, and losing
  // chats on a restart (every Render redeploy is a restart) is unacceptable.
  // The rollback journal fsyncs each commit straight into app.db — no separate
  // WAL file to lose, and every connection sees the same committed data.
  db.pragma("journal_mode = DELETE");
  db.pragma("synchronous = FULL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  console.log(`[db] App database ready at ${DB_PATH} (chats + messages).`);
  return db;
}

export function db() {
  if (!globalThis.__lcda_db) globalThis.__lcda_db = open();
  return globalThis.__lcda_db;
}

const nowISO = () => new Date().toISOString();

function titleFrom(question) {
  const s = String(question || "New chat").trim().replace(/\s+/g, " ");
  return s.length > 70 ? s.slice(0, 67) + "…" : s;
}

function safeParseAnswer(content) {
  try {
    return JSON.parse(content);
  } catch (err) {
    console.warn(`[db] Could not parse a stored assistant answer as JSON (${err.message}); rendering the raw text as an unverified answer instead of discarding it.`);
    // Return the SAME wrapper shape consumers read ({verified, answer:{...}}), so the
    // salvaged text still renders instead of being dropped as a refusal.
    return { verified: false, data_availability: "unavailable", sources_used: [], grounding: [], answer: { summary: String(content), blocks: [], claims: [], data_gaps: [] } };
  }
}

export function createChat(firstQuestion) {
  const id = randomUUID();
  const share_id = randomBytes(9).toString("base64url"); // ~12 url-safe chars
  const title = titleFrom(firstQuestion);
  const t = nowISO();
  db()
    .prepare(`INSERT INTO chats (id, title, share_id, created_at, updated_at) VALUES (?,?,?,?,?)`)
    .run(id, title, share_id, t, t);
  return { id, title, share_id, created_at: t, updated_at: t };
}

export function listChats() {
  return db()
    .prepare(`SELECT id, title, share_id, created_at, updated_at FROM chats ORDER BY updated_at DESC`)
    .all();
}

// All saved chart styling for a set of messages, as { [messageId]: { [blockIndex]: style } }.
// ONE query keyed by message ids (replaces an N+1 of one SELECT per assistant message).
// Bad JSON is skipped — styling is cosmetic; never let it break loading a chat.
function loadChartStylesForMessages(messageIds) {
  const out = {};
  if (!messageIds.length) return out;
  const placeholders = messageIds.map(() => "?").join(",");
  const rows = db().prepare(`SELECT message_id, block_index, style FROM chart_styles WHERE message_id IN (${placeholders})`).all(...messageIds);
  for (const r of rows) {
    try { (out[r.message_id] ||= {})[r.block_index] = JSON.parse(r.style); } catch { /* skip unreadable style */ }
  }
  return out;
}

export function getChat(id) {
  const chat = db().prepare(`SELECT * FROM chats WHERE id = ?`).get(id);
  if (!chat) return null;
  const rawMessages = db()
    .prepare(`SELECT id, role, content, seq, created_at FROM messages WHERE chat_id = ? ORDER BY seq`)
    .all(id);
  const stylesByMsg = loadChartStylesForMessages(rawMessages.map((m) => m.id));
  const messages = rawMessages.map((m) => {
    if (m.role !== "assistant") return m;
    // Attach saved chart styling so the live and read-only share views render the user's colors/sizes.
    return { ...m, content: safeParseAnswer(m.content), chart_styles: stylesByMsg[m.id] || {} };
  });
  return { ...chat, messages };
}

// Save (or clear) the cosmetic styling for one chart. An empty/falsy style
// removes the row, which is exactly what "Reset to defaults" should do. Throws if
// message_id doesn't exist (FK) — the caller turns that into a clear 404.
export function setChartStyle(messageId, blockIndex, style) {
  const idx = Number(blockIndex);
  if (!messageId || !Number.isInteger(idx) || idx < 0) {
    throw new Error(`Invalid chart reference (messageId=${messageId}, blockIndex=${blockIndex}).`);
  }
  const hasStyle = style && typeof style === "object" && !Array.isArray(style) && Object.keys(style).length > 0;
  if (!hasStyle) {
    const r = db().prepare(`DELETE FROM chart_styles WHERE message_id = ? AND block_index = ?`).run(messageId, idx);
    return { cleared: true, removed: r.changes };
  }
  db()
    .prepare(
      `INSERT INTO chart_styles (message_id, block_index, style, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(message_id, block_index) DO UPDATE SET style = excluded.style, updated_at = excluded.updated_at`,
    )
    .run(messageId, idx, JSON.stringify(style), nowISO());
  return { saved: true };
}

export function getChatByShareId(shareId) {
  const row = db().prepare(`SELECT id FROM chats WHERE share_id = ?`).get(shareId);
  return row ? getChat(row.id) : null;
}

function nextSeq(chatId) {
  const r = db().prepare(`SELECT COALESCE(MAX(seq), 0) AS m FROM messages WHERE chat_id = ?`).get(chatId);
  return (r.m || 0) + 1;
}

export function addUserMessage(chatId, text) {
  const id = randomUUID();
  const t = nowISO();
  const seq = nextSeq(chatId);
  db()
    .prepare(`INSERT INTO messages (id, chat_id, seq, role, content, created_at) VALUES (?,?,?,?,?,?)`)
    .run(id, chatId, seq, "user", String(text), t);
  db().prepare(`UPDATE chats SET updated_at = ? WHERE id = ?`).run(t, chatId);
  return { id, seq };
}

export function addAnswerMessage(chatId, answer) {
  const id = randomUUID();
  const t = nowISO();
  const seq = nextSeq(chatId);
  db()
    .prepare(`INSERT INTO messages (id, chat_id, seq, role, content, created_at) VALUES (?,?,?,?,?,?)`)
    .run(id, chatId, seq, "assistant", JSON.stringify(answer), t);
  db().prepare(`UPDATE chats SET updated_at = ? WHERE id = ?`).run(t, chatId);
  return { id, seq };
}

export function deleteChat(id) {
  return db().prepare(`DELETE FROM chats WHERE id = ?`).run(id).changes > 0;
}
