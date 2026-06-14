// Save (or clear) the cosmetic styling for one chart.
//
// A chart is identified by (messageId, blockIndex) — its position in the stored
// answer's blocks. The style payload is COSMETIC only (colors, axis text sizes,
// bar options); it never touches the verified answer, so it can't affect the
// accuracy guarantee. An empty/omitted style clears the saved styling (Reset).
// Only the main chat app calls this; the read-only share view hides the control.

import type { NextRequest } from "next/server";
// @ts-ignore — JS module, no types
import { setChartStyle } from "@/lib/db/index.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: { messageId?: string; blockIndex?: number; style?: unknown };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body." }), { status: 400 });
  }

  const { messageId, blockIndex, style } = body;
  if (!messageId || typeof blockIndex !== "number") {
    return new Response(JSON.stringify({ error: "messageId (string) and blockIndex (number) are required." }), { status: 400 });
  }

  try {
    const res = setChartStyle(messageId, blockIndex, style ?? null);
    return Response.json({ ok: true, ...res });
  } catch (err) {
    // A foreign-key failure means the message no longer exists (e.g. a stale
    // client after the chat was deleted) — say so plainly with a 404.
    const msg = err instanceof Error ? err.message : String(err);
    const missing = /FOREIGN KEY|constraint/i.test(msg);
    return new Response(
      JSON.stringify({ error: missing ? "That chart's message no longer exists, so its styling can't be saved." : msg }),
      { status: missing ? 404 : 400 },
    );
  }
}
