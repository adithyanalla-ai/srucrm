import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const waConfigured = () => Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
const GRAPH = () => `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION || "v21.0"}`;

function bodyOf(m: any): string {
  switch (m.type) {
    case "text": return m.text?.body ?? "";
    case "button": return m.button?.text ?? "";
    case "interactive": return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "[interactive reply]";
    case "image": case "video": case "document": case "audio": return m[m.type]?.caption ?? `[${m.type}]`;
    case "location": return "[location shared]";
    default: return `[${m.type ?? "message"}]`;
  }
}

/** Persist one inbound WhatsApp message (idempotent on wa message id). Click-to-WhatsApp ad referrals become Meta attribution. */
export async function processInboundMessage(value: any, m: any) {
  const contact = (value.contacts ?? []).find((c: any) => c.wa_id === m.from) ?? value.contacts?.[0];
  const ref = m.referral;
  const { data, error } = await supabaseAdmin().rpc("crm_ingest_whatsapp", { p: {
    wa_id: m.from, profile_name: contact?.profile?.name ?? "", message_id: m.id, type: m.type, body: bodyOf(m),
    timestamp: m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString(),
    ...(ref ? { acquisition_source: "META", platform: /instagram/i.test(ref.source_url ?? "") ? "instagram" : "facebook", campaign_name: ref.headline ?? "Click-to-WhatsApp ad", ad_id: ref.source_id ?? "", ad_name: ref.headline ?? "" } : {}),
  } });
  if (error) throw new Error(error.message);
  return data as { lead_id?: string; duplicate_event?: boolean };
}

const RANK = ["QUEUED", "SENT", "DELIVERED", "READ", "FAILED"];
export async function processStatus(s: any) {
  const status = s.status === "sent" ? "SENT" : s.status === "delivered" ? "DELIVERED" : s.status === "read" ? "READ" : s.status === "failed" ? "FAILED" : null;
  if (!status || !RANK.includes(status)) return;
  await supabaseAdmin().rpc("crm_update_whatsapp_status", { p_wa_message_id: s.id, p_status: status, p_error: s.errors?.[0]?.title ?? null });
}

/** Official Cloud API send. Returns the message id; throws with the API's own error text on failure (never fakes success). */
export async function sendWhatsApp(to: string, payload: { text?: string; template?: { name: string; language: string; variables?: string[] } }) {
  if (!waConfigured()) throw Object.assign(new Error("WhatsApp Business API is not configured"), { code: "not_configured" });
  const body = payload.template ? {
    messaging_product: "whatsapp", to, type: "template",
    template: { name: payload.template.name, language: { code: payload.template.language }, ...(payload.template.variables?.length ? { components: [{ type: "body", parameters: payload.template.variables.map((t) => ({ type: "text", text: t })) }] } : {}) },
  } : { messaging_product: "whatsapp", to, type: "text", text: { body: payload.text, preview_url: false } };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12_000);
  try {
    const res = await fetch(`${GRAPH()}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, { method: "POST", headers: { Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j?.error?.message ?? `WhatsApp API error (${res.status})`);
    return { id: j.messages?.[0]?.id as string | undefined };
  } finally { clearTimeout(t); }
}
