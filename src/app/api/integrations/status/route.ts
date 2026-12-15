import { authed, handler } from "@/lib/server/api";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";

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
export const GET = handler(async () => {
  await authed("ADMIN");
  const present = Object.fromEntries(Object.entries(REQUIRED).map(([p, vars]) => [p, vars.map((v) => ({ name: v, set: !!process.env[v] }))]));
  let rows: unknown[] = [];
  if (hasServiceRole()) { const { data } = await supabaseAdmin().from("integration_settings").select("provider, status, last_success_at, last_event_at, last_error, last_error_at, config").order("provider"); rows = data ?? []; }
  const { data: failed } = hasServiceRole() ? await supabaseAdmin().from("webhook_events").select("provider").eq("status", "FAILED") : { data: [] };
  const failedBy: Record<string, number> = {}; (failed ?? []).forEach((f: any) => { failedBy[f.provider] = (failedBy[f.provider] ?? 0) + 1; });
  return { present, rows, failedBy, serviceRole: hasServiceRole() };
});
