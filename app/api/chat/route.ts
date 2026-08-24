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

// Turn a stored assistant answer's summary into plain text, with {{cN}} claim
// tokens resolved to their actual values so the agent sees what was really said
// (e.g. "...income is 59013").
function resolveClaimTokens(a: any): string {
  const byId = new Map((a.claims || []).map((c: any) => [c.id, c]));
  return String(a.summary || "").replace(/\{\{(\w+)\}\}/g, (_m, id) => {
    const c: any = byId.get(id);
    if (!c) return "";
    if (c.value == null) return "(unavailable)";
    const unit = c.unit && c.unit !== "$" ? ` ${c.unit}` : "";
    return `${c.value}${unit}`;
  });
}

// How many prior-turn grounding facts to replay per answer. Long multi-county
// answers can ground dozens of values; replaying all of them on every later turn
// grows the prompt without helping. When the cap trims the list the rendered text
// SAYS SO (never a silent truncation) so an operator reading the transcript knows
// the earlier turn had more data than the model was reminded of.
const HISTORY_GROUNDING_CAP = 24;

// Render a stored assistant answer as conversation history for the agent.
//
// This carries four things the old summary-only rendering threw away: the values
// that were actually fetched, the SOURCE and vintage each one came from, what was
// displayed, and what was missing. That is what lets a follow-up resolve against
// the earlier turn — "add Bryan County" needs to know the metric was ACS B19013,
// "show that as a chart" needs to know a table was shown, and "why no rent
// figure" needs to know it was a data gap rather than an oversight.
//
// DELIBERATELY OMITS the gN grounding ids. Grounding ids are re-minted from g1 on
// every turn, so replaying "g1" from an earlier answer would collide with THIS
// turn's g1. The verifier compares a claim's value against the value stored under
// the id it cites, so a stale id whose value happened to match would PASS the gate
// while attributing the number to the wrong source. Replaying the facts as prose
// (no ids) keeps the context and makes that failure impossible: to cite any of
// these again the model must re-fetch them with a tool this turn.
function answerToHistoryText(stored: any): string {
  const a = stored?.answer;
  if (!a) {
    // A refusal or a failed answer is still useful history — it tells the model
    // (and an operator reading the transcript) what was already tried and why it
    // did not produce an answer, instead of looking like an unanswered question.
    const why =
      stored?.verification?.unsupported?.[0] ||
      stored?.error ||
      "no reason was recorded";
    return `(no answer was produced for that question — ${why})`;
  }

  const sections: string[] = [resolveClaimTokens(a)];

  const grounded = (stored?.grounding || []) as any[];
  if (grounded.length) {
    const shown = grounded.slice(0, HISTORY_GROUNDING_CAP);
    const lines = shown.map((g: any) => {
      const value =
        g.value == null
          ? "not available"
          : `${g.value}${g.unit && g.unit !== "$" ? ` ${g.unit}` : ""}`;
      const modeled = g.sourced === false ? ", modeled estimate" : "";
      const src = g.source_name ? ` [${g.source_name}${modeled}]` : "";
      return `- ${g.label}: ${value}${src}`;
    });
    if (grounded.length > shown.length) {
      lines.push(
        `- (${grounded.length - shown.length} further value(s) fetched that turn are not listed here)`,
      );
    }
    sections.push(
      `Data I fetched for that answer (from an EARLIER turn — these are NOT tool results for the current turn and have no grounding ids; to state any of them again you must re-fetch it with a tool):\n${lines.join("\n")}`,
    );
  }

  const blocks = (a.blocks || []) as any[];
  if (blocks.length) {
    const described = blocks.map((b: any) => {
      const kind = b.type === "chart" ? `${b.chart_type || "chart"} chart` : b.type;
      return b.title ? `${kind} "${b.title}"` : kind;
    });
    sections.push(`I displayed: ${described.join("; ")}.`);
  }

  if (a.data_gaps?.length) {
    sections.push(`Not covered by that answer: ${a.data_gaps.join("; ")}`);
  }

  return sections.join("\n\n");
}

// Prior turns of this chat as {role, content} text pairs for the agent's memory.
function buildHistory(chat: any): { role: "user" | "assistant"; content: string }[] {
  const msgs = chat?.messages || [];
  return msgs.map((m: any) =>
    m.role === "user"
      ? { role: "user" as const, content: String(m.content) }
      : { role: "assistant" as const, content: answerToHistoryText(m.content) },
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
