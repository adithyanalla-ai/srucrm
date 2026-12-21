import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
const id = z.string().uuid();
const STATUS = z.enum(["NEW_ENQUIRY", "AWAITING_RESPONSE", "IN_CONVERSATION", "AWAITING_STUDENT_DETAILS", "QUALIFIED", "NOT_INTERESTED", "SPAM", "CLOSED"]);
const contact = z.object({ full_name: z.string().max(120).optional(), mobile: z.string().max(20).optional(), email: z.string().max(160).optional(), programme: z.string().max(120).optional(), qualification: z.string().max(120).optional(), city: z.string().max(120).optional(), state: z.string().max(120).optional() }).strict();
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("mark_read"), conversation_id: id }),
  z.object({ action: z.literal("set_status"), conversation_id: id, status: STATUS, note: z.string().max(500).optional() }),
  z.object({ action: z.literal("assign"), conversation_id: id, counsellor_id: id.nullable() }),
  z.object({ action: z.literal("add_note"), conversation_id: id, body: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal("update_contact"), conversation_id: id, contact }),
  z.object({ action: z.literal("set_followup"), conversation_id: id, at: z.string().datetime({ offset: true }), note: z.string().max(500).optional() }),
  z.object({ action: z.literal("match_candidates"), conversation_id: id }),
  z.object({ action: z.literal("convert"), conversation_id: id, details: contact.optional(), assign_to: id.nullable().optional() }),
  z.object({ action: z.literal("link_lead"), conversation_id: id, lead_id: id }),
  z.object({ action: z.literal("template_save"), template: z.object({ id: id.optional(), category: z.string().max(40).optional(), title: z.string().max(120).optional(), language: z.enum(["en", "te", "hi"]).optional(), body: z.string().max(1000).optional(), is_active: z.boolean().optional(), sort_order: z.number().int().optional() }).strict() }),
]);

/**
 * Every staff action on the inbox. The API only authenticates and validates the shape; WHO may do WHAT is decided again inside the
 * database functions (admin-only assign / templates; counsellors only on conversations assigned to them), so the API cannot be used to bypass it.
 */
export const POST = handler(async (req) => {
  const { sb } = await authed(); const b = await body(req, schema, 20_000);
  switch (b.action) {
    case "mark_read": await rpc(sb, "crm_social_mark_read", { p_conv: b.conversation_id }); return { ok: true };
    case "set_status": return await rpc(sb, "crm_social_set_status", { p_conv: b.conversation_id, p_status: b.status, p_note: b.note ?? null });
    case "assign": return await rpc(sb, "crm_social_assign", { p_conv: b.conversation_id, p_counsellor: b.counsellor_id });
    case "add_note": return { id: await rpc(sb, "crm_social_add_note", { p_conv: b.conversation_id, p_body: b.body }) };
    case "update_contact": return await rpc(sb, "crm_social_update_contact", { p_conv: b.conversation_id, p: b.contact });
    case "set_followup": return await rpc(sb, "crm_social_set_followup", { p_conv: b.conversation_id, p_at: b.at, p_note: b.note ?? null });
    case "match_candidates": return { candidates: await rpc(sb, "crm_social_match_candidates", { p_conv: b.conversation_id }) };
    case "convert": return await rpc(sb, "crm_social_convert_to_lead", { p_conv: b.conversation_id, p_details: b.details ?? {}, p_assign_to: b.assign_to ?? null });
    case "link_lead": return await rpc(sb, "crm_social_link_lead", { p_conv: b.conversation_id, p_lead: b.lead_id });
    case "template_save": return { id: await rpc(sb, "crm_social_template_save", { p: b.template }) };
  }
});
