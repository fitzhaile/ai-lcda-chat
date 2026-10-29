"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import AnswerView from "./AnswerView";

type ChatSummary = { id: string; title: string; share_id: string; updated_at: string };
// id + styles are present for persisted assistant messages; styles maps a chart's
// block index to its saved cosmetic styling.
type Msg = { role: "user" | "assistant"; content: any; id?: string; styles?: Record<number, any> };

const EXAMPLES = [
  "What are the major employers in Liberty County?",
  "How does Liberty County compare to nearby counties on income?",
  "What incentives are available to new businesses?",
  "What is the unemployment rate?",
  "What is the population of Liberty County?",
  "How has Liberty County's median household income changed over time?",
];

const PLACEHOLDER_FULL = "Ask about Liberty County — employers, wages, sites, demographics…";
const PLACEHOLDER_SHORT = "Ask about Liberty County…";

function errorAnswer(text: string) {
  return {
    verified: false,
    answer: { summary: "", blocks: [{ type: "callout", variant: "warning", text }], claims: [], data_gaps: [] },
    grounding: [],
    sources_used: [],
    data_availability: "unavailable",
  };
}

// In the streaming status, show source ACRONYMS uppercase (BLS, ACS, BEA, EIA,
// HUD, FRED, QCEW, LAUS, GDP, NAICS…) and non-acronym source names title-cased
// (Census). Only touches known source tokens, so surrounding prose and county
// names (Liberty, Chatham…) are left alone.
const SOURCE_ACRONYMS = new Set([
  "bls", "bea", "acs", "eia", "hud", "fred", "gdp", "naics", "qcew", "laus",
  "saipe", "cbsa", "fips", "usda", "noaa", "sba", "epa", "irs", "usgs", "cdc", "fmr", "lcda",
]);
function prettifySources(text: string): string {
  return text.replace(/\b[A-Za-z][A-Za-z]+\b/g, (w) => {
    const lw = w.toLowerCase();
    if (SOURCE_ACRONYMS.has(lw)) return w.toUpperCase();
    if (lw === "census") return "Census";
    return w;
  });
}

export default function ChatApp() {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [drawer, setDrawer] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async () => {
    try {
      const r = await fetch("/api/chats");
      const d = await r.json();
      setChats(d.chats || []);
    } catch {
      /* sidebar stays as-is */
    }
  }, []);

  useEffect(() => {
    loadChats();
  }, [loadChats]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, status]);

  const newChat = () => {
    setActiveId(null);
    setMessages([]);
    setStatus("");
    setDrawer(false);
  };

  const openChat = async (id: string) => {
    setDrawer(false);
    if (id === activeId) return;
    try {
      const r = await fetch(`/api/chats/${id}`);
      if (!r.ok) return;
      const d = await r.json();
      setActiveId(id);
      setMessages((d.chat.messages || []).map((m: any) => ({ role: m.role, content: m.content, id: m.id, styles: m.chart_styles })));
      setStatus("");
    } catch {
      /* ignore */
    }
  };

  const removeChat = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    await fetch(`/api/chats/${id}`, { method: "DELETE" });
    if (id === activeId) newChat();
    loadChats();
  };

  const send = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    setInput("");
    setMessages((m) => [...m, { role: "user", content: question }]);
    setBusy(true);
    setStatus("Starting…");
    let settled = false; // once the answer/server-error is shown, a later read() failure is a benign post-stream drop
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, chatId: activeId }),
      });
      if (!res.ok || !res.body) throw new Error(`Request failed (${res.status}).`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: any;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          if (ev.type === "chat") setActiveId(ev.chatId);
          else if (ev.type === "status") setStatus(ev.text);
          else if (ev.type === "answer") {
            settled = true;
            setMessages((m) => [...m, { role: "assistant", content: ev.answer, id: ev.messageId }]);
            setStatus("");
          } else if (ev.type === "error") {
            settled = true;
            setMessages((m) => [...m, { role: "assistant", content: errorAnswer(ev.text) }]);
            setStatus("");
          }
        }
      }
      loadChats();
    } catch (err: any) {
      // Only surface an error if the answer/server-error wasn't already shown — a read()
      // that throws AFTER the answer arrived is a benign post-stream drop, not a failure.
      if (!settled) setMessages((m) => [...m, { role: "assistant", content: errorAnswer(`Something went wrong: ${err?.message || err}`) }]);
    } finally {
      setBusy(false);
      setStatus("");
    }
  };

  const empty = messages.length === 0 && !busy;

  return (
    <div className="app-shell">
      {drawer ? <div className="sidebar-backdrop" onClick={() => setDrawer(false)} /> : null}

      <aside className={`sidebar${drawer ? " sidebar--open" : ""}`}>
        <div className="sidebar__brand">
          <div className="sidebar__mark">L</div>
          <div>
            <div className="sidebar__brand-name">LCDA AI</div>
            <div className="sidebar__brand-sub">Liberty County · GA</div>
          </div>
        </div>
        <button className="sidebar__new" onClick={newChat}>
          <Icon name="plus" />
          New chat
        </button>
        <div className="sidebar__section">Recent</div>
        <div className="sidebar__list">
          {chats.length === 0 ? (
            <div className="sidebar__empty">No chats yet</div>
          ) : (
            chats.map((c) => (
              // Row is a div; the open and delete controls are SIBLING buttons (no nested
              // interactive elements — valid markup, both keyboard-operable).
              <div key={c.id} className={`sidebar__item${c.id === activeId ? " sidebar__item--active" : ""}`}>
                <button type="button" className="sidebar__item-open" onClick={() => openChat(c.id)}>
                  <span className="sidebar__item-title">{c.title}</span>
                </button>
                <button type="button" className="sidebar__del" aria-label="Delete chat" onClick={(e) => removeChat(c.id, e)}>
                  <Icon name="trash" />
                </button>
              </div>
            ))
          )}
        </div>
        <div className="sidebar__foot">
          <span className="freshness">Dataset · refreshed Jun 2026</span>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="topbar__btn" onClick={() => setDrawer(true)} aria-label="Open menu">
            <Icon name="menu" />
          </button>
          <div className="sidebar__mark" style={{ width: 28, height: 28, fontSize: 14 }}>
            L
          </div>
          <span className="topbar__name">LCDA AI</span>
          <span className="topbar__spacer" />
          <button className="topbar__btn" onClick={newChat} aria-label="New chat">
            <Icon name="plus" />
          </button>
        </header>

        {empty ? (
          // New/empty chat: greeting + the input centered vertically (like ChatGPT/
          // Claude), with example prompts below. On first send this collapses to the
          // normal scrolling transcript + bottom composer.
          <div className="welcome">
            <div className="empty">
              <div className="empty__mark">L</div>
              <h1>Ask about Liberty County</h1>
              <p>Data-backed answers on employers, workforce, wages, sites, incentives, and demographics — every figure verified against its source.</p>
            </div>
            <div className="welcome__composer">
              <Composer value={input} onChange={setInput} onSubmit={() => send(input)} disabled={busy} centered />
            </div>
            <div className="chips">
              {EXAMPLES.map((q, i) => (
                <button key={i} className="chip" onClick={() => send(q)}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            <div className="conversation" ref={scrollRef}>
              <div className="conversation__inner">
                {messages.map((m, i) =>
                  m.role === "user" ? (
                    <div className="msg msg--user" key={i}>
                      <div className="bubble">{m.content}</div>
                    </div>
                  ) : (
                    <div className="msg" key={i}>
                      <AnswerView result={m.content} messageId={m.id} chartStyles={m.styles} editable />
                    </div>
                  ),
                )}
                {busy ? (
                  <div className="msg">
                    <div className="thinking">
                      <span className="thinking__dots">
                        <i />
                        <i />
                        <i />
                      </span>
                      <span className="thinking__text">{status ? prettifySources(status) : "Thinking…"}</span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
            <Composer value={input} onChange={setInput} onSubmit={() => send(input)} disabled={busy} />
          </>
        )}
      </div>
    </div>
  );
}

function Composer({
  value,
  onChange,
  onSubmit,
  disabled,
  centered = false,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  disabled: boolean;
  centered?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  // On a one-line (empty) input the full placeholder wraps and gets clipped on
  // narrow phones, so use a short placeholder there and the descriptive one when
  // there's room. Starts FULL (matches SSR), narrows after mount via matchMedia.
  const [placeholder, setPlaceholder] = useState(PLACEHOLDER_FULL);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 600px)");
    const apply = () => setPlaceholder(mq.matches ? PLACEHOLDER_SHORT : PLACEHOLDER_FULL);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // Auto-grow to fit the typed text; also re-runs when the placeholder swaps so an
  // empty input snaps back to one line (some browsers size an empty box to the
  // placeholder's wrapped height).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [value, placeholder]);

  return (
    <div className={`composer${centered ? " composer--centered" : ""}`}>
      <div className="composer__inner">
        <div className="composer__box">
          <textarea
            ref={ref}
            className="composer__input"
            rows={1}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                onSubmit();
              }
            }}
          />
          <button className="composer__send" onClick={onSubmit} disabled={disabled || !value.trim()} aria-label="Send">
            <Icon name="send" />
          </button>
        </div>
        <div className="composer__note">Answers are verified against source data before they’re shown.</div>
      </div>
    </div>
  );
}

function Icon({ name }: { name: "plus" | "menu" | "trash" | "send" }) {
  const common = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (name === "plus") return <svg {...common}><path d="M8 3v10M3 8h10" /></svg>;
  if (name === "menu") return <svg {...common}><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /></svg>;
  if (name === "trash") return <svg {...common} width={14} height={14}><path d="M3 4.5h10M6.5 4.5V3.5h3v1M5 4.5l.5 8h5l.5-8" /></svg>;
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 16V4M5 9l5-5 5 5" />
    </svg>
  );
}
