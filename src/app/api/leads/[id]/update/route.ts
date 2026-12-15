import { ApiError, authed, body, handler, rpc } from "@/lib/server/api";
import { updateLeadSchema } from "@/lib/schemas";
import { normaliseIndianMobile } from "@/lib/phone";
import { z } from "zod";

export const dynamic = "force-dynamic";
/** The counsellor workflow: stage + call outcome + note + follow-up in ONE database transaction (crm_update_lead). */
export const POST = handler(async (req, { params }) => {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) throw new ApiError(400, "Invalid lead");
  const { sb } = await authed();
  const b = await body(req, updateLeadSchema);
  const fields = { ...(b.fields ?? {}) };
  for (const k of ["mobile", "alternate_mobile"] as const) {
    if (fields[k]) { const n = normaliseIndianMobile(fields[k]); if (!n) throw new ApiError(422, "Enter a valid 10-digit Indian mobile number"); fields[k] = n; }
  }
  return rpc(sb, "crm_update_lead", {
    p_lead_id: id, p_expected_version: b.expected_version ?? null, p_stage: b.stage ?? null, p_call_outcome: b.call_outcome ?? null,
    p_call_duration: b.call_duration ?? null, p_note: b.note ?? null, p_priority: b.priority ?? null, p_closure_reason: b.closure_reason ?? null,
    p_follow_up_at: b.follow_up_at ?? null, p_follow_up_type: b.follow_up_type ?? "PHONE_CALL", p_follow_up_notes: b.follow_up_notes ?? null,
    p_follow_up_priority: b.follow_up_priority ?? null, p_complete_follow_up_id: b.complete_follow_up_id ?? null, p_fields: fields,
  });
});
