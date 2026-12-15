import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
export const dynamic = "force-dynamic";
export const POST = handler(async (req) => { const { sb } = await authed(); const b = await body(req, z.object({ full_name: z.string().trim().min(2).max(120), phone: z.string().trim().max(20).optional() })); await rpc(sb, "crm_update_my_profile", { p_full_name: b.full_name, p_phone: b.phone ?? null }); return { saved: true }; });
