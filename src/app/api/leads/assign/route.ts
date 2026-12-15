import { authed, body, handler, rpc } from "@/lib/server/api";
import { assignSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN"); const b = await body(req, assignSchema, 400_000);
  const n = b.counsellor_ids && b.counsellor_ids.length > 1
    ? await rpc<number>(sb, "crm_distribute_leads", { p_lead_ids: b.lead_ids, p_counsellors: b.counsellor_ids })
    : await rpc<number>(sb, "crm_assign_leads", { p_lead_ids: b.lead_ids, p_counsellor: b.counsellor_id ?? b.counsellor_ids![0], p_reason: b.reason ?? null });
  return { assigned: n };
});
