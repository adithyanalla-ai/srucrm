import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Permanently deletes the selected leads in ONE transaction. Admin only; the database re-checks the role, scope, protection and the typed phrase. */
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({
    lead_ids: z.array(z.string().uuid()).min(1).max(500), scope: z.enum(["PRODUCTION", "TEST", "ALL"]).default("PRODUCTION"),
    phrase: z.string().max(40), confirm_activity: z.boolean().default(false), reason: z.string().trim().max(300).optional(),
  }), 100_000);
  return rpc(sb, "crm_lead_delete_execute", { p_lead_ids: b.lead_ids, p_scope: b.scope, p_phrase: b.phrase, p_confirm_activity: b.confirm_activity, p_reason: b.reason ?? null });
});
