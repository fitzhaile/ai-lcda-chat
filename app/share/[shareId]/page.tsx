// Read-only shared conversation. Server-rendered from the share id, so all text,
// charts, and tables are preserved (the SVG renderer runs server-side here).
import AnswerView from "@/components/AnswerView";
// @ts-ignore — JS module, no types
import { getChatByShareId } from "@/lib/db/index.mjs";
import { notFound } from "next/navigation";
import type { Metadata } from "next";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ shareId: string }> }): Promise<Metadata> {
  const { shareId } = await params;
  const chat = getChatByShareId(shareId);
  return { title: chat ? `${chat.title} — LCDA AI` : "Shared conversation — LCDA AI" };
}

export default async function SharePage({ params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await params;
  const chat = getChatByShareId(shareId);
  if (!chat) notFound();

  return (
    <div className="share">
      <header className="share__head">
        <div className="sidebar__mark">L</div>
        <div>
          <div className="sidebar__brand-name">LCDA AI</div>
          <div className="sidebar__brand-sub">Shared conversation · read-only</div>
        </div>
        <span style={{ flex: 1 }} />
        <a className="chip" href="/">Ask your own question</a>
      </header>
      <main className="share__body">
        {chat.messages.map((m: any, i: number) =>
          m.role === "user" ? (
            <div className="msg msg--user" key={i}>
              <div className="bubble">{m.content}</div>
            </div>
          ) : (
            <div className="msg" key={i}>
              {/* Read-only: show the owner's saved chart styling, but no editable
                  Format control (editable={false}) so viewers can't change it. */}
              <AnswerView result={m.content} messageId={m.id} chartStyles={m.chart_styles} editable={false} />
            </div>
          ),
        )}
      </main>
    </div>
  );
}
