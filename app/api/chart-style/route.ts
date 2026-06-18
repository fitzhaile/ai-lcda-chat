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
import { z } from "zod";

// The cosmetic style is persisted verbatim and later re-rendered — including on the
// public, unauthenticated share page — so validate it at this write boundary as a
// second layer behind the renderer's own palette guard (lib/render/svg.mjs). Colors
// must be recognizable tokens (hex / CSS var() / rgb()/hsl() / a bare name), never an
// attribute-breakout payload; sizes are clamped to sane ranges; unknown keys are
// dropped. Anything malformed is rejected with a plain-English 400 rather than stored.
const COLOR_TOKEN = /^(#[0-9a-fA-F]{3,8}|var\(--[a-zA-Z0-9_-]+\)|rgba?\([\d.,%\s]+\)|hsla?\([\d.,%\s]+\)|[a-zA-Z]{1,20})$/;
const sizePt = z.number().min(4).max(80);
const StyleSchema = z
  .object({
    palette: z.array(z.string().regex(COLOR_TOKEN)).max(64).optional(),
    xAxisFontSize: sizePt.optional(),
    yAxisFontSize: sizePt.optional(),
    legendFontSize: sizePt.optional(),
    multiColorBars: z.boolean().optional(),
    barThickness: z.number().min(0.1).max(5).optional(),
    title: z.string().max(500).optional(),
    titleFontSize: sizePt.optional(),
  })
  .nullable();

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

  // Reject a malformed/oversized style instead of persisting it. A null or empty
  // object still clears the saved styling (Reset), exactly as before.
  const parsedStyle = StyleSchema.safeParse(style ?? null);
  if (!parsedStyle.success) {
    return new Response(
      JSON.stringify({ error: "Invalid chart style: colors must be valid CSS color tokens and sizes within range." }),
      { status: 400 },
    );
  }

  try {
    const res = setChartStyle(messageId, blockIndex, parsedStyle.data ?? null);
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
