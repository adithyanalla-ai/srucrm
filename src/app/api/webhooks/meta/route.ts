import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/lib/server/api";
import { finishEvent, markConnected, recordEvent, safeEqual, verifyHmac } from "@/lib/server/webhooks";
import { processMetaLead } from "@/lib/server/meta";
import { hasServiceRole } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Meta webhook verification handshake (hub.challenge). */
export function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams; const expected = process.env.META_VERIFY_TOKEN;
  if (expected && p.get("hub.mode") === "subscribe" && safeEqual(p.get("hub.verify_token") ?? "", expected)) return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * Lead Ads webhook. Steps: verify X-Hub-Signature-256 → persist event (idempotent on leadgen_id) → fetch the lead with the Page token →
 * normalise → dedupe → create/update lead → apply assignment rules → realtime update. Always answers 200 once the event is stored,
 * because Meta disables subscriptions that return errors; failed processing is retried by /api/cron/reminders with exponential back-off.
 */
export async function POST(req: NextRequest) {
  if (!hasServiceRole() || !process.env.META_APP_SECRET) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!rateLimit(`meta:${clientIp(req)}`, 600, 60_000)) return NextResponse.json({ ok: false }, { status: 429 });
  const raw = await req.text();
  if (!verifyHmac(raw, req.headers.get("x-hub-signature-256"), process.env.META_APP_SECRET)) return NextResponse.json({ ok: false, code: "bad_signature" }, { status: 401 });
  let body: any; try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: false }, { status: 400 }); }

  const results: { id: string; status: string }[] = [];
  for (const entry of body?.entry ?? []) for (const ch of entry?.changes ?? []) {
    if (ch?.field !== "leadgen" || !ch.value?.leadgen_id) continue;
    const v = { ...ch.value, page_id: ch.value.page_id ?? entry.id };
    const ev = await recordEvent("META_LEADS", String(v.leadgen_id), "leadgen", v, true);
    if (ev.replay) { results.push({ id: v.leadgen_id, status: "replay" }); continue; }
    try {
      const r = await processMetaLead(v);
      await finishEvent(ev.id, "META_LEADS", { ok: true, leadId: r.lead_id }); await markConnected("META_LEADS");
      results.push({ id: v.leadgen_id, status: "processed" });
    } catch (e) {
      await finishEvent(ev.id, "META_LEADS", { ok: false, error: (e as Error).message, attempts: ev.attempts });
      results.push({ id: v.leadgen_id, status: "queued_for_retry" });
    }
  }
  return NextResponse.json({ ok: true, results });
}
