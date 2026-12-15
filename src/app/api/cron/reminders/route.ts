import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { bearerOk, finishEvent, markConnected } from "@/lib/server/webhooks";
import { processMetaLead } from "@/lib/server/meta";
import { processInboundMessage } from "@/lib/server/whatsapp";
import { ingestLead, websiteToIngest, type WebsiteSubmission } from "@/lib/server/ingest";
import { websiteLeadSchema } from "@/lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Scheduled job (Vercel Cron sends `Authorization: Bearer $CRON_SECRET`):
 *  1. crm_run_reminders() — upcoming / overdue follow-up notifications (also runs inside Postgres via pg_cron when available).
 *  2. Retry FAILED webhook events whose back-off has elapsed (website, Formspree, Meta, WhatsApp).
 * Both steps are idempotent, so running from several schedulers at once is harmless.
 */
export async function GET(req: NextRequest) {
  if (!hasServiceRole() || !process.env.CRON_SECRET) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!bearerOk(req.headers.get("authorization"), process.env.CRON_SECRET)) return NextResponse.json({ ok: false }, { status: 401 });
  const db = supabaseAdmin();
  const reminders = await db.rpc("crm_run_reminders");
  const { data: due } = await db.from("webhook_events").select("id, provider, payload, attempts").eq("status", "FAILED").lte("next_retry_at", new Date().toISOString()).order("received_at").limit(50);
  let retried = 0, recovered = 0;
  for (const ev of due ?? []) {
    retried++;
    try {
      let leadId: string | null = null;
      if (ev.provider === "META_LEADS") leadId = (await processMetaLead(ev.payload as never)).lead_id;
      else if (ev.provider === "WEBSITE" || ev.provider === "FORMSPREE") {
        const p = websiteLeadSchema.parse({ ...(((ev.payload as any)?.submission ?? ev.payload) as object), submission_id: (ev.payload as any)?.submission_id ?? (ev.payload as any)?.submission?.submission_id });
        leadId = (await ingestLead(websiteToIngest(p as unknown as WebsiteSubmission))).lead_id;
      } else if (ev.provider === "WHATSAPP") leadId = (await processInboundMessage((ev.payload as any).value, (ev.payload as any).message)).lead_id ?? null;
      else { await finishEvent(ev.id, ev.provider as never, { ok: true, ignored: true }); continue; }
      await finishEvent(ev.id, ev.provider as never, { ok: true, leadId }); await markConnected(ev.provider as never); recovered++;
    } catch (e) { await finishEvent(ev.id, ev.provider as never, { ok: false, error: (e as Error).message, attempts: ev.attempts }); }
  }
  return NextResponse.json({ ok: true, reminders: reminders.data, retried, recovered });
}
