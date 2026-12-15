import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { finishEvent, markConnected } from "@/lib/server/webhooks";
import { processMetaLead } from "@/lib/server/meta";
import { processInboundMessage } from "@/lib/server/whatsapp";
import { ingestLead, websiteToIngest, type WebsiteSubmission } from "@/lib/server/ingest";
import { websiteLeadSchema } from "@/lib/schemas";

const BATCH = 50;
const CLAIM_MS = 10 * 60_000; // a claimed event is not picked up by an overlapping run for 10 minutes

/**
 * Retries FAILED webhook events whose back-off has elapsed (attempt cap + back-off live in finishEvent: 8 attempts).
 * Each event is claimed atomically (conditional update of next_retry_at) so overlapping runs never process one event twice;
 * processing is idempotent on the provider event id, so duplicate leads cannot be created.
 */
export async function retryFailedWebhooks() {
  const db = supabaseAdmin();
  const { data: due } = await db.from("webhook_events").select("id, provider, payload, attempts, next_retry_at").eq("status", "FAILED").lte("next_retry_at", new Date().toISOString()).order("received_at").limit(BATCH);
  let retried = 0, recovered = 0, failed = 0;
  for (const ev of due ?? []) {
    const claim = await db.from("webhook_events").update({ next_retry_at: new Date(Date.now() + CLAIM_MS).toISOString() }).eq("id", ev.id).eq("status", "FAILED").eq("next_retry_at", ev.next_retry_at).select("id");
    if (!claim.data?.length) continue; // claimed by another run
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
  return { retried, recovered, failed };
}
