import { z } from "zod";
import { authed, body, handler, rpc, ApiError } from "@/lib/server/api";
import { prefillFromLead } from "@/lib/applications/prefill";
import { ALLOWED_KEYS, completionPercent, type AppData } from "@/lib/applications/template";

export const dynamic = "force-dynamic";
const value = z.union([z.string().max(300), z.boolean(), z.array(z.string().max(40)).max(20)]);
const method = z.enum(["ONLINE", "OFFLINE"]);
const schema = z.union([
  z.object({ lead_id: z.string().uuid(), method }),
  z.object({
    method,
    student: z.object({ full_name: z.string().trim().min(2).max(120), mobile: z.string().trim().min(10).max(20), email: z.string().trim().max(120).optional(), programme: z.string().trim().max(120).optional(), is_synthetic: z.boolean().optional() }),
    data: z.record(value).optional(), assign_to: z.string().uuid().nullish(), auto: z.boolean().optional(),
  }),
]);

/**
 * Create (or return the existing) application.
 *   { lead_id, method }          for an existing student — idempotent: a repeated request never creates a second application or number
 *   { method, student, data }    for a NEW student — the lead and the application are created together, in one database transaction, and only now
 *                                (a student who already exists is returned as `duplicate` with the matches the caller may see; nothing is created)
 */
export const POST = handler(async (req) => {
  const { sb, profile } = await authed();
  const b = await body(req, schema, 60_000);
  if ("lead_id" in b) {
    const { data: lead } = await sb.from("leads").select("full_name, mobile, alternate_mobile, email, state, district, programme, qualification, stream, preferred_language, acquisition_source").eq("id", b.lead_id).is("deleted_at", null).maybeSingle();
    if (!lead) throw new ApiError(404, "Lead not found or not assigned to you.", "not_found");
    return rpc(sb, "crm_application_create", { p_lead: b.lead_id, p_method: b.method, p_data: prefillFromLead(lead) });
  }
  const clean: AppData = {}; for (const [k, v] of Object.entries(b.data ?? {})) if (ALLOWED_KEYS.has(k)) clean[k] = v;
  const admin = profile.role === "ADMIN";
  if (!admin && (b.assign_to || b.auto)) throw new ApiError(403, "Only an administrator can choose the counsellor.", "forbidden");
  clean.full_name = b.student.full_name; clean.mobile = b.student.mobile.replace(/\D/g, "").slice(-10); if (b.student.email) clean.email = b.student.email;
  return rpc<{ created?: boolean; application?: { id: string } }>(sb, "crm_application_start_new", {
    p_method: b.method, p_student: { ...b.student, is_synthetic: admin && !!b.student.is_synthetic }, p_data: clean, p_assign_to: admin ? b.assign_to ?? null : null, p_auto: admin && !!b.auto,
  }).then(async (r) => {
    if (r?.created && r.application && b.method === "ONLINE") {      // store the real completion percentage for the data typed before the first save
      await rpc(sb, "crm_application_save", { p_app: r.application.id, p_data: {}, p_completion: completionPercent(clean), p_expected_version: null }).catch(() => undefined);
    }
    return r;
  });
});
