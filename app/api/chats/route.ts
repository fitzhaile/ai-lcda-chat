// List saved chats for the sidebar.
// @ts-ignore — JS module, no types
import { listChats } from "@/lib/db/index.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ chats: listChats() });
}
