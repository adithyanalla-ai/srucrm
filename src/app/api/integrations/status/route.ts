import { authed, handler } from "@/lib/server/api";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { appUrl, websiteUrl } from "@/lib/server/app-url";

export const dynamic = "force-dynamic";
const REQUIRED: Record<string, string[]> = {
  WEBSITE: ["WEBSITE_INGEST_TOKEN"],
  META_LEADS: ["META_APP_SECRET", "META_VERIFY_TOKEN", "META_PAGE_ACCESS_TOKEN"],
  META_INSTAGRAM: ["META_APP_SECRET", "META_MESSAGING_VERIFY_TOKEN (or META_VERIFY_TOKEN)", "META_MESSAGING_PAGE_ACCESS_TOKEN", "META_MESSAGING_PAGE_ID", "META_INSTAGRAM_ACCOUNT_ID"],
  META_FACEBOOK: ["META_APP_SECRET", "META_MESSAGING_VERIFY_TOKEN (or META_VERIFY_TOKEN)", "META_MESSAGING_PAGE_ACCESS_TOKEN", "META_MESSAGING_PAGE_ID"],
  META_MARKETING: ["META_MARKETING_ACCESS_TOKEN", "META_AD_ACCOUNT_ID"],
  WHATSAPP: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET"],
  AI_CALLING: ["AI_CALLING_WEBHOOK_SECRET"],
};
/** Returns which required server variables are SET (booleans only). Secret values never leave the server. */
export const GET = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const present = Object.fromEntries(Object.entries(REQUIRED).map(([p, vars]) => [p, vars.map((v) => ({ name: v, set: v.includes(" (or ") ? !!(process.env[v.split(" ")[0]] || process.env[v.match(/\(or (\w+)\)/)![1]]) : !!process.env[v] }))]));
  let rows: unknown[] = [];
  if (hasServiceRole()) { const { data } = await supabaseAdmin().from("integration_settings").select("provider, status, last_success_at, last_event_at, last_error, last_error_at, config").order("provider"); rows = data ?? []; }
  // Per-provider event summary from the durable event log (counts only; no payloads, no personal data).
  const { data: ev } = hasServiceRole() ? await supabaseAdmin().from("webhook_events").select("provider, status, received_at, processed_at, next_retry_at, attempts").order("received_at", { ascending: false }).limit(2000) : { data: [] };
  const failedBy: Record<string, number> = {}; const summary: Record<string, { lastReceivedAt: string | null; lastProcessedAt: string | null; failed: number; retrying: number; exhausted: number; total: number; pending: number }> = {};
  for (const e of (ev ?? []) as any[]) {
    const s = (summary[e.provider] ??= { lastReceivedAt: null, lastProcessedAt: null, failed: 0, retrying: 0, exhausted: 0, total: 0, pending: 0 });
    s.total++; if (!s.lastReceivedAt || e.received_at > s.lastReceivedAt) s.lastReceivedAt = e.received_at;
    if (e.processed_at && e.status === "PROCESSED" && (!s.lastProcessedAt || e.processed_at > s.lastProcessedAt)) s.lastProcessedAt = e.processed_at;
    if (e.status === "RECEIVED" || e.status === "PROCESSING") s.pending++;
    if (e.status === "FAILED") { s.failed++; failedBy[e.provider] = (failedBy[e.provider] ?? 0) + 1; if (e.next_retry_at) s.retrying++; else s.exhausted++; }
  }
  // Social inbox evidence (counts and timestamps only). A read error (migration not applied yet) is reported as null, never as zero.
  const ov = await sb.rpc("crm_social_overview");
  const social = { overview: ov.error ? null : ov.data, migrationApplied: !ov.error, sendEnabled: process.env.META_MESSAGING_SEND_ENABLED === "true", humanAgent: process.env.META_HUMAN_AGENT_ENABLED === "true" };
  return { social, present, rows, failedBy, summary, serviceRole: hasServiceRole(), urls: { messagingWebhook: `${appUrl(req.url)}/api/webhooks/meta-messaging`, app: appUrl(req.url), website: websiteUrl(), websiteEndpoint: `${appUrl(req.url)}/api/leads/website` } };
});
