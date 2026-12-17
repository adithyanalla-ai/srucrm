import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Read-only preview of what deleting the selected leads would remove or protect. Admin only; deletes nothing. */
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ lead_ids: z.array(z.string().uuid()).min(1).max(2000), scope: z.enum(["PRODUCTION", "TEST", "ALL"]).default("PRODUCTION") }), 200_000);
  return rpc(sb, "crm_lead_delete_preview", { p_lead_ids: b.lead_ids, p_scope: b.scope });
});
