import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
export const dynamic = "force-dynamic";
export const POST = handler(async (req) => { const { sb } = await authed(); const b = await body(req, z.object({ conversation_id: z.string().uuid() })); await rpc(sb, "crm_mark_conversation_read", { p_conversation: b.conversation_id }); return { read: true }; });
