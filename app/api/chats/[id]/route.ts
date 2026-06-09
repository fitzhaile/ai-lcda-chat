// Load or delete a single chat.
import type { NextRequest } from "next/server";
// @ts-ignore — JS module, no types
import { getChat, deleteChat } from "@/lib/db/index.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const chat = getChat(id);
  if (!chat) return new Response(JSON.stringify({ error: "Chat not found." }), { status: 404 });
  return Response.json({ chat });
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return Response.json({ ok: deleteChat(id) });
}
