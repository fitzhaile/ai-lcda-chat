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
  } catch {
    return { summary: content, blocks: [], claims: [], data_gaps: [] };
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

export function getChat(id) {
  const chat = db().prepare(`SELECT * FROM chats WHERE id = ?`).get(id);
  if (!chat) return null;
  const messages = db()
    .prepare(`SELECT id, role, content, seq, created_at FROM messages WHERE chat_id = ? ORDER BY seq`)
    .all(id)
    .map((m) => ({ ...m, content: m.role === "assistant" ? safeParseAnswer(m.content) : m.content }));
  return { ...chat, messages };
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
