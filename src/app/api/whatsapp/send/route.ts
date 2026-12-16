import { z } from "zod";
import { ApiError, authed, body, handler } from "@/lib/server/api";
import { sendWhatsApp, waConfigured } from "@/lib/server/whatsapp";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const schema = z.object({
  conversation_id: z.string().uuid(),
  text: z.string().trim().min(1).max(1500).optional(),
  template: z.object({ name: z.string().max(100), language: z.string().max(10), variables: z.array(z.string().max(200)).max(10).optional() }).optional(),
}).refine((v) => v.text || v.template, { message: "Write a message or choose a template" });

/**
 * Authorised reply through the official WhatsApp Cloud API. The conversation is read with the CALLER'S session, so row-level security
 * decides whether they may message this student at all. Free-form text only inside WhatsApp's 24-hour customer-service window;
 * outside it an approved template is required.
 */
export const POST = handler(async (req) => {
  const { sb, profile } = await authed(); const b = await body(req, schema);
  if (!waConfigured()) throw new ApiError(503, "The WhatsApp Business API is not configured, so in-app replies are unavailable. Use “Open in WhatsApp” to message from the WhatsApp app instead.", "not_configured");
  const { data: conv } = await sb.from("whatsapp_conversations").select("id, wa_id, lead_id, last_inbound_at").eq("id", b.conversation_id).maybeSingle();
  if (!conv) throw new ApiError(404, "Conversation not found.");
  if (conv.lead_id) {   // test leads must never receive real messages
    const { data: l } = await sb.from("leads").select("is_synthetic").eq("id", conv.lead_id).maybeSingle();
    if (l?.is_synthetic) throw new ApiError(422, "This is a test lead: outbound messages are disabled.", "test_lead");
  }
  const inWindow = conv.last_inbound_at && Date.now() - new Date(conv.last_inbound_at).getTime() < 24 * 3_600_000;
  if (!b.template && !inWindow) throw new ApiError(422, "The 24-hour reply window has closed. Send an approved template message instead.", "window_closed");
  const db = supabaseAdmin();
  try {
    const sent = await sendWhatsApp(conv.wa_id, b.template ? { template: b.template } : { text: b.text });
    await db.rpc("crm_record_whatsapp_outbound", { p_conversation: conv.id, p_sender: profile.id, p_body: b.text ?? `[template: ${b.template!.name}]`, p_template: b.template?.name ?? null, p_wa_message_id: sent.id ?? null, p_status: "SENT", p_error: null });
    return { sent: true };
  } catch (e) {
    await db.rpc("crm_record_whatsapp_outbound", { p_conversation: conv.id, p_sender: profile.id, p_body: b.text ?? `[template: ${b.template?.name}]`, p_template: b.template?.name ?? null, p_wa_message_id: null, p_status: "FAILED", p_error: (e as Error).message.slice(0, 300) });
    throw new ApiError(502, `WhatsApp did not accept the message: ${(e as Error).message}`, "wa_failed");
  }
});
