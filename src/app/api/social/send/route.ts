import { z } from "zod";
import { ApiError, authed, body, handler, rateLimit } from "@/lib/server/api";
import { describeSendError, replyAllowance, sendSocialMessage, type SocialPlatform } from "@/lib/server/social";
import { conversationForReply } from "@/lib/server/social-access";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const schema = z.object({ conversation_id: z.string().uuid(), text: z.string().trim().min(1).max(1000), template_id: z.string().uuid().optional() });

/**
 * Manual reply through the official Meta Send API. The conversation is read with the CALLER'S session, so row-level security
 * decides whether this person may reply at all (administrators: everything; counsellors: their own conversations). Nothing is ever
 * sent automatically. Replies are blocked unless META_MESSAGING_SEND_ENABLED=true, outside Meta's messaging window and for test data.
 */
export const POST = handler(async (req) => {
  const { sb, profile } = await authed(); const b = await body(req, schema, 8_000);
  if (!rateLimit(`socialsend:${profile.id}`, 60, 60_000)) throw new ApiError(429, "You are sending too quickly. Wait a moment.");
  const c = await conversationForReply(sb, b.conversation_id);
  if (!c) throw new ApiError(404, "Conversation not found.");
  if (profile.role !== "ADMIN" && c.assigned_to !== profile.id) throw new ApiError(403, "This conversation is not assigned to you.");
  const allow = replyAllowance(c);
  if (!allow.ok) throw new ApiError(allow.reason === "window_closed" || allow.reason === "test" ? 422 : 503, allow.message, allow.reason);
  const db = supabaseAdmin(); const base = { conversation_id: c.id, sender: profile.id, body: b.text, template_id: b.template_id ?? null };
  try {
    const sent = await sendSocialMessage(c.platform as SocialPlatform, c.participant_id, b.text, allow.tag);
    const r = await db.rpc("crm_social_record_outbound", { p: { ...base, message_id: sent.mid, status: "SENT" } });
    if (r.error) throw new ApiError(500, "The message was sent but could not be recorded. Do not resend it; check the conversation in Instagram / Messenger.", "record_failed");
    return { sent: true };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const msg = describeSendError(e);
    await db.rpc("crm_social_record_outbound", { p: { ...base, message_id: null, status: "FAILED", error: msg } });
    throw new ApiError(502, msg, "send_failed");
  }
});
