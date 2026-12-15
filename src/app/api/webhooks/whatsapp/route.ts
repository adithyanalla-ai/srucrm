import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/lib/server/api";
import { finishEvent, markConnected, recordEvent, safeEqual, verifyHmac } from "@/lib/server/webhooks";
import { processInboundMessage, processStatus } from "@/lib/server/whatsapp";
import { hasServiceRole } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams; const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  if (expected && p.get("hub.mode") === "subscribe" && safeEqual(p.get("hub.verify_token") ?? "", expected)) return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  return new NextResponse("Forbidden", { status: 403 });
}

/** WhatsApp Business Cloud API webhook: inbound messages + delivery statuses. Signature-verified, persisted first, idempotent per message id. */
export async function POST(req: NextRequest) {
  const secret = process.env.WHATSAPP_APP_SECRET || process.env.META_APP_SECRET;
  if (!hasServiceRole() || !secret) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!rateLimit(`wa:${clientIp(req)}`, 900, 60_000)) return NextResponse.json({ ok: false }, { status: 429 });
  const raw = await req.text();
  if (!verifyHmac(raw, req.headers.get("x-hub-signature-256"), secret)) return NextResponse.json({ ok: false, code: "bad_signature" }, { status: 401 });
  let body: any; try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: false }, { status: 400 }); }

  for (const entry of body?.entry ?? []) for (const ch of entry?.changes ?? []) {
    const v = ch?.value; if (!v) continue;
    for (const s of v.statuses ?? []) { try { await processStatus(s); } catch (e) { console.error("[wa] status", (e as Error).message); } }
    for (const m of v.messages ?? []) {
      const ev = await recordEvent("WHATSAPP", String(m.id), `message:${m.type}`, { value: { ...v, statuses: undefined, messages: undefined }, message: m }, true);
      if (ev.replay) continue;
      try {
        const r = await processInboundMessage(v, m);
        await finishEvent(ev.id, "WHATSAPP", { ok: true, leadId: r.lead_id ?? null }); await markConnected("WHATSAPP");
      } catch (e) { await finishEvent(ev.id, "WHATSAPP", { ok: false, error: (e as Error).message, attempts: ev.attempts }); }
    }
  }
  return NextResponse.json({ ok: true });
}
