// Streaming chat endpoint.
//
// Streams newline-delimited JSON: a `chat` event (id + share id), a series of
// plain-English `status` events from the answer engine (plan → sources → compose
// → verify), then a single `answer` event with the fully VERIFIED structured
// answer. Raw model output is never streamed — unverified numbers must not reach
// the user. The Q&A is persisted to SQLite.

import type { NextRequest } from "next/server";
// @ts-ignore — JS module, no types
import { answerQuestion } from "@/lib/answer/orchestrator.mjs";
// @ts-ignore — JS module, no types
import { answerQuestionAgentic } from "@/lib/answer/agent.mjs";
// @ts-ignore — JS module, no types
import { getComposer, composerMode } from "@/lib/answer/composer.mjs";
// @ts-ignore — JS module, no types
import { createChat, getChat, addUserMessage, addAnswerMessage } from "@/lib/db/index.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Turn a stored assistant answer into plain text for conversation history, with
// {{cN}} claim tokens resolved to their actual values so the agent sees what was
// really said (e.g. "...income is 59013") and can resolve follow-ups against it.
function answerToText(stored: any): string {
  const a = stored?.answer;
  if (!a) return "(no verified answer was produced)";
  const byId = new Map((a.claims || []).map((c: any) => [c.id, c]));
  return String(a.summary || "").replace(/\{\{(\w+)\}\}/g, (_m, id) => {
    const c: any = byId.get(id);
    if (!c) return "";
    if (c.value == null) return "(unavailable)";
    const unit = c.unit && c.unit !== "$" ? ` ${c.unit}` : "";
    return `${c.value}${unit}`;
  });
}

// Prior turns of this chat as {role, content} text pairs for the agent's memory.
function buildHistory(chat: any): { role: "user" | "assistant"; content: string }[] {
  const msgs = chat?.messages || [];
  return msgs.map((m: any) =>
    m.role === "user"
      ? { role: "user" as const, content: String(m.content) }
      : { role: "assistant" as const, content: answerToText(m.content) },
  );
}

export async function POST(req: NextRequest) {
  let body: { question?: string; chatId?: string };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body." }), { status: 400 });
  }
  const question = (body.question || "").trim();
  if (!question) {
    return new Response(JSON.stringify({ error: "Please include a question." }), { status: 400 });
  }

  const encoder = new TextEncoder();
  // Abort the engine if the client goes away: req.signal fires on disconnect, and the
  // stream's cancel() fires if the consumer (e.g. a closed tab) drops the response body.
  const ac = new AbortController();
  req.signal?.addEventListener("abort", () => ac.abort(), { once: true });
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
      const status = (text: string, level = "info") => send({ type: "status", level, text });

      // Engine logs go in full to the server console (operator debuggability). The
      // USER-facing stream is cleaned to source/data progress only: no token/cost
      // lines, no raw fetch URLs, no internal grounding ids — nothing that isn't
      // about the data or its source. Returns null to drop a line from the stream.
      const cleanForUser = (m: string): string | null => {
        const t = String(m).trim();
        if (/\bin:\s*\d|\bout:\s*\d|cacheR:|\btokens?\b/i.test(t)) return null; // Claude token/cost line
        if (/total\s*\$\s*\d/i.test(t)) return null; // spend-ledger line
        if (/^Fetch(ed)?\s+https?:\/\//i.test(t)) return null; // raw fetch URLs
        return t.replace(/\s*→\s*g\d+\b/g, "").replace(/\s{2,}/g, " ").trim(); // strip grounding ids
      };
      const relay = (m: string, level: string) => {
        console.log(`[engine] ${m}`);
        const u = cleanForUser(m);
        if (u) status(u, level);
      };
      const streamLog = {
        info: (m: string) => relay(m, "info"),
        step: (m: string) => relay(m, "step"),
        ok: (m: string) => relay(m, "ok"),
        warn: (m: string) => relay(m, "warn"),
        error: (m: string) => relay(m, "error"),
        change: (m: string) => relay(m, "info"),
        skip: (m: string) => relay(m, "info"),
        blank: () => {},
      };

      let chat: any = null;
      try {
        chat = body.chatId ? getChat(body.chatId) : null;
        if (!chat) chat = createChat(question);
        send({ type: "chat", chatId: chat.id, shareId: chat.share_id, title: chat.title });
        addUserMessage(chat.id, question);

        const mode = composerMode();
        let result: any;
        if (mode === "live") {
          const history = buildHistory(chat); // prior turns only (current question added above, in DB)
          status(
            history.length
              ? `Answering with the live agent (with ${history.length} earlier turn(s) of context)…`
              : "Answering with the live agent…",
            "step",
          );
          result = await (answerQuestionAgentic as any)(question, { history, log: streamLog, signal: ac.signal });
        } else {
          status("Answering with the mock composer…", "step");
          result = await (answerQuestion as any)(question, { compose: getComposer(), log: streamLog, signal: ac.signal });
        }
        const saved = addAnswerMessage(chat.id, result);

        // Include the message id so the client can persist chart styling on this
        // brand-new answer without waiting for a reload (charts are keyed by it).
        send({ type: "answer", answer: result, messageId: saved.id });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Persist a refusal-shaped assistant message so the chat doesn't dangle as a
        // question with no answer (and the failure reason survives a reload).
        if (chat) {
          try {
            addAnswerMessage(chat.id, { verified: false, data_availability: "unavailable", sources_used: [], grounding: [], answer: null, error: msg });
          } catch { /* best-effort — don't mask the original error */ }
        }
        send({ type: "error", text: `The answer engine hit a problem: ${msg}` });
      } finally {
        controller.close();
      }
    },
    cancel() {
      ac.abort(); // consumer dropped the stream (e.g. closed tab) — stop the engine
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform" },
  });
}
