import { z } from "zod";
import { removeObjects } from "@/lib/applications/server";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Permanently deletes the selected leads in ONE transaction. Admin only; the database re-checks the role, scope, protection and the typed phrase. */
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({
    lead_ids: z.array(z.string().uuid()).min(1).max(500), scope: z.enum(["PRODUCTION", "TEST", "ALL"]).default("PRODUCTION"),
    phrase: z.string().max(40), confirm_activity: z.boolean().default(false), reason: z.string().trim().max(300).optional(),
  }), 100_000);
  // Collect application-document storage paths first (RLS-gated read); the rows cascade-delete with the lead.
  const { data: apps } = await sb.from("applications").select("id").in("lead_id", b.lead_ids);
  const { data: docs } = apps?.length ? await sb.from("application_documents").select("storage_path").in("application_id", apps.map((a) => a.id)) : { data: [] };
  const out = await rpc(sb, "crm_lead_delete_execute", { p_lead_ids: b.lead_ids, p_scope: b.scope, p_phrase: b.phrase, p_confirm_activity: b.confirm_activity, p_reason: b.reason ?? null });
  await removeObjects((docs ?? []).map((d) => d.storage_path as string)); // best-effort; the database is authoritative
  return out;
});
