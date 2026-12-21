import { authed, handler, ApiError } from "@/lib/server/api";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { GRAPH } from "@/lib/server/meta";
import { verifySocial } from "@/lib/server/social";
import { appUrl } from "@/lib/server/app-url";

export const dynamic = "force-dynamic";
const get = async (url: string) => { const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10_000); try { const r = await fetch(url, { signal: ctl.signal, cache: "no-store" }); return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) }; } finally { clearTimeout(t); } };

/**
 * "Test connection" is REAL: it calls the provider with the configured credential and reports exactly what came back.
 * Missing credentials are reported as Not Configured — a connection is never simulated.
 */
export const POST = handler(async (req, { params }) => {
  await authed("ADMIN"); const { provider } = await params; const db = supabaseAdmin();
  const set = async (status: string, error: string | null) => { await db.from("integration_settings").update({ status, last_error: error, last_error_at: error ? new Date().toISOString() : null, ...(status === "CONNECTED" ? { last_success_at: new Date().toISOString() } : {}) }).eq("provider", provider); return { status, message: error ?? "Connection verified" }; };
  switch (provider) {
    case "META_LEADS": {
      if (!process.env.META_APP_SECRET || !process.env.META_VERIFY_TOKEN) return set("NOT_CONFIGURED", "META_APP_SECRET and META_VERIFY_TOKEN are not set.");
      if (!process.env.META_PAGE_ACCESS_TOKEN) return set("PERMISSION_REQUIRED", "META_PAGE_ACCESS_TOKEN is not set. Webhooks are verified but leads cannot be retrieved until a Page token with leads_retrieval permission is added.");
      const r = await get(`${GRAPH()}/me?fields=id,name&access_token=${encodeURIComponent(process.env.META_PAGE_ACCESS_TOKEN)}`);
      if (!r.ok) return set(r.json?.error?.code === 190 || r.status === 400 ? "PERMISSION_REQUIRED" : "CONNECTION_ERROR", `Meta rejected the token: ${r.json?.error?.message ?? r.status}`);
      return set("CONNECTED", null);
    }
    case "META_INSTAGRAM": case "META_FACEBOOK": {
      // Real Graph calls with the configured Page token. "Connected" only when Meta confirmed the token, the Page and (for Facebook) the subscription.
      const v = await verifySocial(provider === "META_INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK");
      if (v.status !== "VERIFIED") { const r = await set(v.status, v.message); return { ...r, checks: v.checks }; }
      const { data: seen } = await db.from("webhook_events").select("id").eq("provider", provider).eq("status", "PROCESSED").limit(1);
      const note = provider === "META_INSTAGRAM" && !seen?.length ? " The webhook is confirmed once the first Instagram message arrives." : "";
      const r = await set("CONNECTED", null); return { ...r, message: `Credentials verified with Meta.${note}`, checks: v.checks };
    }
    case "META_MARKETING": {
      if (!process.env.META_MARKETING_ACCESS_TOKEN || !process.env.META_AD_ACCOUNT_ID) return set("NOT_CONFIGURED", "META_MARKETING_ACCESS_TOKEN and META_AD_ACCOUNT_ID are not set. Cost metrics show “Not Available” until verified spend exists.");
      const r = await get(`${GRAPH()}/act_${process.env.META_AD_ACCOUNT_ID.replace(/^act_/, "")}?fields=name,currency&access_token=${encodeURIComponent(process.env.META_MARKETING_ACCESS_TOKEN)}`);
      return r.ok ? set("CONNECTED", null) : set("PERMISSION_REQUIRED", `Meta Marketing API: ${r.json?.error?.message ?? r.status}`);
    }
    case "WHATSAPP": {
      if (!process.env.WHATSAPP_ACCESS_TOKEN || !process.env.WHATSAPP_PHONE_NUMBER_ID) return set("NOT_CONFIGURED", "WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are not set.");
      const r = await get(`${GRAPH()}/${process.env.WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name&access_token=${encodeURIComponent(process.env.WHATSAPP_ACCESS_TOKEN)}`);
      return r.ok ? set("CONNECTED", null) : set(r.status === 401 || r.status === 403 ? "PERMISSION_REQUIRED" : "CONNECTION_ERROR", `WhatsApp Cloud API: ${r.json?.error?.message ?? r.status}`);
    }
    case "WEBSITE": {
      if (!process.env.WEBSITE_INGEST_TOKEN) return set("NOT_CONFIGURED", "WEBSITE_INGEST_TOKEN is not set on this CRM.");
      // Real checks, no simulation: (1) the public URL resolves to THIS ingestion endpoint (catches a stale domain), (2) the database write path works.
      const url = `${appUrl(req.url)}/api/leads/website`;
      const r = await get(url);
      if (!r.ok || r.json?.endpoint !== "website-ingestion") return set("CONNECTION_ERROR", `The configured public URL (${appUrl(req.url) || "NEXT_PUBLIC_APP_URL not set"}) did not answer as the website ingestion endpoint (HTTP ${r.status}). Check NEXT_PUBLIC_APP_URL and the domain assigned to this deployment.`);
      const probe = await db.from("webhook_events").select("id", { head: true, count: "exact" }).eq("provider", "WEBSITE");
      if (probe.error) return set("CONNECTION_ERROR", `The database rejected the service-role check: ${probe.error.message}`);
      const { data } = await db.from("webhook_events").select("id").eq("provider", "WEBSITE").eq("status", "PROCESSED").limit(1);
      return data?.length ? set("CONNECTED", null) : set("NOT_CONFIGURED", "The endpoint is reachable and the token is set, but no real website submission has been received yet. Submit the landing-page form once to verify the whole path.");
    }
    case "AI_CALLING": {
      if (!process.env.AI_CALLING_WEBHOOK_SECRET) return set("NOT_CONFIGURED", "No AI calling provider is connected. The endpoint is ready for a future provider.");
      const { data } = await db.from("webhook_events").select("id").eq("provider", "AI_CALLING").eq("status", "PROCESSED").limit(1);
      return data?.length ? set("CONNECTED", null) : set("NOT_CONFIGURED", "Secret is set, but the provider has not sent an event yet.");
    }
    default: throw new ApiError(404, "Unknown integration");
  }
});
