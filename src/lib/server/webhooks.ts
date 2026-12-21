import "server-only";
import crypto from "node:crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a), bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
/** Verify `sha256=<hex>` (Meta / WhatsApp X-Hub-Signature-256, or our own x-sru-signature) over the RAW request body. */
export function verifyHmac(raw: string, header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return safeEqual(expected, header.trim());
}
export function bearerOk(header: string | null, token: string | undefined): boolean {
  if (!token || !header) return false;
  const m = header.match(/^Bearer\s+(.+)$/i);
  return !!m && safeEqual(m[1].trim(), token);
}

/** FORMSPREE is LEGACY: Formspree was discontinued; the value remains only so historical events/rows stay readable and recoverable. */
export type Provider = "META_LEADS" | "WEBSITE" | "FORMSPREE" | "WHATSAPP" | "AI_CALLING" | "META_INSTAGRAM" | "META_FACEBOOK";
const MAX_ATTEMPTS = 8;
// Student enquiries must not be abandoned after a few hours of CRM downtime: ~10 days of retries (back-off is capped at 6 h) before an administrator is alerted.
const maxAttempts = (provider: Provider) => (provider === "WEBSITE" || provider === "FORMSPREE" ? 48 : MAX_ATTEMPTS);
const backoffMs = (n: number) => Math.min(6 * 3_600_000, 60_000 * 2 ** Math.min(n, 9));

/**
 * Persist-first webhook handling. The raw event is stored BEFORE any business logic runs, keyed by (provider, event id).
 * Replays of an already-PROCESSED event are acknowledged without side effects; FAILED events are retried by the cron job.
 */
export async function recordEvent(provider: Provider, eventId: string, eventType: string, payload: unknown, signatureValid: boolean | null) {
  const db = supabaseAdmin();
  const ins = await db.from("webhook_events").insert({ provider, external_event_id: eventId, event_type: eventType, payload: payload as never, signature_valid: signatureValid, status: "RECEIVED" }).select("id, status, attempts").single();
  if (!ins.error) return { id: ins.data.id as string, replay: false as const, attempts: 0 };
  if (ins.error.code !== "23505") throw new Error(`webhook persistence failed: ${ins.error.message}`);
  await db.rpc("crm_webhook_note_replay", { p_provider: provider, p_event_id: eventId });          // counted for the monitoring panel; the replay itself never re-processes
  const ex = await db.from("webhook_events").select("id, status, attempts").eq("provider", provider).eq("external_event_id", eventId).single();
  if (ex.error) throw new Error(ex.error.message);
  const done = ex.data.status === "PROCESSED" || ex.data.status === "IGNORED";
  return { id: ex.data.id as string, replay: done, attempts: ex.data.attempts as number };
}

export async function finishEvent(id: string, provider: Provider, outcome: { ok: true; leadId?: string | null; ignored?: boolean } | { ok: false; error: string; attempts: number }) {
  const db = supabaseAdmin(); const now = new Date().toISOString();
  if (outcome.ok) {
    await db.from("webhook_events").update({ status: outcome.ignored ? "IGNORED" : "PROCESSED", processed_at: now, error: null, lead_id: outcome.leadId ?? null, next_retry_at: null }).eq("id", id);
    await db.from("integration_settings").update({ last_event_at: now, last_success_at: now, last_error: null }).eq("provider", provider);
  } else {
    const attempts = outcome.attempts + 1;
    await db.from("webhook_events").update({ status: "FAILED", attempts, error: outcome.error.slice(0, 1000), next_retry_at: attempts >= maxAttempts(provider) ? null : new Date(Date.now() + backoffMs(attempts)).toISOString() }).eq("id", id);
    await db.from("integration_settings").update({ last_event_at: now, last_error: outcome.error.slice(0, 500), last_error_at: now, status: "CONNECTION_ERROR" }).eq("provider", provider).eq("status", "CONNECTED");
    await db.from("integration_settings").update({ last_event_at: now, last_error: outcome.error.slice(0, 500), last_error_at: now }).eq("provider", provider).neq("status", "CONNECTED");
  }
}

export async function markConnected(provider: Provider) {
  await supabaseAdmin().from("integration_settings").update({ status: "CONNECTED", last_success_at: new Date().toISOString() }).eq("provider", provider).in("status", ["NOT_CONFIGURED", "CONNECTION_ERROR", "PERMISSION_REQUIRED"]);
}
export async function integrationNotice(provider: Provider, status: "NOT_CONFIGURED" | "PERMISSION_REQUIRED" | "CONNECTION_ERROR", msg: string) {
  const db = supabaseAdmin();
  await db.from("integration_settings").update({ status, last_error: msg, last_error_at: new Date().toISOString() }).eq("provider", provider);
  const { data: admins } = await db.from("user_profiles").select("id").eq("role", "ADMIN").eq("is_active", true);
  const day = new Date().toISOString().slice(0, 10);
  // Plain insert: ON CONFLICT (user_id, dedupe_key) cannot target the PARTIAL unique index (42P10). A repeat on the same day is a 23505 we ignore.
  for (const a of admins ?? []) {
    const r = await db.from("notifications").insert({ user_id: a.id, kind: "INTEGRATION_ERROR", title: `${provider.replace("_", " ")} integration needs attention`, body: msg.slice(0, 200), link: "/admin/integrations", dedupe_key: `integ:${provider}:${day}` });
    if (r.error && r.error.code !== "23505") console.error("[integration] notification failed", r.error.code);
  }
}
