import { authed, handler } from "@/lib/server/api";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { appUrl, websiteUrl } from "@/lib/server/app-url";

export const dynamic = "force-dynamic";
const REQUIRED: Record<string, string[]> = {
  WEBSITE: ["WEBSITE_INGEST_TOKEN"],
  FORMSPREE: ["FORMSPREE_WEBHOOK_TOKEN"],
  META_LEADS: ["META_APP_SECRET", "META_VERIFY_TOKEN", "META_PAGE_ACCESS_TOKEN"],
  META_MARKETING: ["META_MARKETING_ACCESS_TOKEN", "META_AD_ACCOUNT_ID"],
  WHATSAPP: ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET"],
  AI_CALLING: ["AI_CALLING_WEBHOOK_SECRET"],
};
/** Returns which required server variables are SET (booleans only). Secret values never leave the server. */
export const GET = handler(async (req) => {
  await authed("ADMIN");
  const present = Object.fromEntries(Object.entries(REQUIRED).map(([p, vars]) => [p, vars.map((v) => ({ name: v, set: !!process.env[v] }))]));
  let rows: unknown[] = [];
  if (hasServiceRole()) { const { data } = await supabaseAdmin().from("integration_settings").select("provider, status, last_success_at, last_event_at, last_error, last_error_at, config").order("provider"); rows = data ?? []; }
  // Per-provider event summary from the durable event log (counts only; no payloads, no personal data).
  const { data: ev } = hasServiceRole() ? await supabaseAdmin().from("webhook_events").select("provider, status, created_at, processed_at, next_retry_at, attempts").order("created_at", { ascending: false }).limit(2000) : { data: [] };
  const failedBy: Record<string, number> = {}; const summary: Record<string, { lastReceivedAt: string | null; lastProcessedAt: string | null; failed: number; retrying: number; exhausted: number; total: number }> = {};
  for (const e of (ev ?? []) as any[]) {
    const s = (summary[e.provider] ??= { lastReceivedAt: null, lastProcessedAt: null, failed: 0, retrying: 0, exhausted: 0, total: 0 });
    s.total++; if (!s.lastReceivedAt || e.created_at > s.lastReceivedAt) s.lastReceivedAt = e.created_at;
    if (e.processed_at && e.status === "PROCESSED" && (!s.lastProcessedAt || e.processed_at > s.lastProcessedAt)) s.lastProcessedAt = e.processed_at;
    if (e.status === "FAILED") { s.failed++; failedBy[e.provider] = (failedBy[e.provider] ?? 0) + 1; if (e.next_retry_at) s.retrying++; else s.exhausted++; }
  }
  return { present, rows, failedBy, summary, serviceRole: hasServiceRole(), urls: { app: appUrl(req.url), website: websiteUrl(), websiteEndpoint: `${appUrl(req.url)}/api/leads/website`, formspreeEndpoint: `${appUrl(req.url)}/api/webhooks/formspree` } };
});
