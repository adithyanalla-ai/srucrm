import { z } from "zod";
import { authed, body, handler, rpc, ApiError } from "@/lib/server/api";
import { prefillFromLead } from "@/lib/applications/prefill";

export const dynamic = "force-dynamic";
/** Create (or return the existing) application for a lead. Idempotent: a repeated request never creates a second application or a second number. */
export const POST = handler(async (req) => {
  const { sb } = await authed();
  const b = await body(req, z.object({ lead_id: z.string().uuid(), method: z.enum(["ONLINE", "OFFLINE"]) }), 2_000);
  const { data: lead } = await sb.from("leads").select("full_name, mobile, alternate_mobile, email, state, district, programme, qualification, stream, preferred_language, acquisition_source").eq("id", b.lead_id).is("deleted_at", null).maybeSingle();
  if (!lead) throw new ApiError(404, "Lead not found or not assigned to you.", "not_found");
  return rpc(sb, "crm_application_create", { p_lead: b.lead_id, p_method: b.method, p_data: prefillFromLead(lead) });
});
