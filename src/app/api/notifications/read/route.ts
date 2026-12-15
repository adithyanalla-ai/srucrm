import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
export const dynamic = "force-dynamic";
export const POST = handler(async (req) => { const { sb } = await authed(); const b = await body(req, z.object({ ids: z.array(z.string().uuid()).max(500).nullable() })); await rpc(sb, "crm_mark_notifications_read", { p_ids: b.ids }); return { read: true }; });
