import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { finishEvent, markConnected } from "@/lib/server/webhooks";
import { processMetaLead } from "@/lib/server/meta";
import { processInboundMessage } from "@/lib/server/whatsapp";
import { ingestLead, websiteToIngest, type WebsiteSubmission } from "@/lib/server/ingest";
import { websiteLeadSchema } from "@/lib/schemas";
import { retryFormspreeMirrors } from "@/lib/server/mirror";

const BATCH = 50;

/**
 * Retries FAILED webhook events whose back-off has elapsed (attempt cap + back-off live in finishEvent: 8 attempts; 48 for website/Formspree enquiries).
 * Events are claimed atomically in the database (`crm_claim_failed_webhooks`: FOR UPDATE SKIP LOCKED + a 10-minute lease), so
 * overlapping runs never process one event twice; processing is idempotent on the provider event id, so duplicate leads cannot be created.
 */
export async function retryFailedWebhooks() {
  const db = supabaseAdmin();
  const claimed = await db.rpc("crm_claim_failed_webhooks", { p_limit: BATCH });
  if (claimed.error) throw new Error(`claim failed: ${claimed.error.message}`);
  const due = (claimed.data ?? []) as { id: string; provider: string; payload: unknown; attempts: number }[];
  let retried = 0, recovered = 0, failed = 0;
  for (const ev of due) {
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
    } catch (e) { failed++; await finishEvent(ev.id, ev.provider as never, { ok: false, error: (e as Error).message, attempts: ev.attempts }); }
  }
  // Secondary copies: re-send Formspree mirrors the website reported as definitely failed (never ambiguous ones). A mirror problem never affects lead processing.
  const mirror = await retryFormspreeMirrors().catch(() => ({ mirror_retried: 0, mirror_delivered: 0, mirror_failed: 0 }));
  return { retried, recovered, failed, ...mirror };
}
