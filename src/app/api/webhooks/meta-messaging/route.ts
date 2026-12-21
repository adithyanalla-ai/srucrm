import { NextRequest, NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/lib/server/api";
import { finishEvent, markConnected, recordEvent, safeEqual, verifyHmac } from "@/lib/server/webhooks";
import { eventKey, extractSocialEvents, processSocialEvent, providerFor, socialEnv } from "@/lib/server/social";
import { hasServiceRole } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Meta webhook verification handshake (hub.challenge). The same URL serves Messenger (object "page") and Instagram (object "instagram"). */
export function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams; const expected = socialEnv().verifyToken;
  if (expected && p.get("hub.mode") === "subscribe" && safeEqual(p.get("hub.verify_token") ?? "", expected)) return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * Messenger / Instagram DM webhook. Steps: verify X-Hub-Signature-256 over the RAW body → persist every normalised event durably
 * (idempotent on the Meta message id) → process → always answer 200 once stored, because Meta disables subscriptions that keep
 * failing. Failed processing stays FAILED and is retried by the 5-minute recovery job. Raw bodies are never logged.
 */
export async function POST(req: NextRequest) {
  if (!hasServiceRole() || !socialEnv().appSecret) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!rateLimit(`metamsg:${clientIp(req)}`, 1200, 60_000)) return NextResponse.json({ ok: false }, { status: 429 });
  const raw = await req.text();
  if (!verifyHmac(raw, req.headers.get("x-hub-signature-256"), socialEnv().appSecret)) return NextResponse.json({ ok: false, code: "bad_signature" }, { status: 401 });
  let body: unknown; try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: false }, { status: 400 }); }

  const results: { status: string }[] = [];
  for (const e of extractSocialEvents(body)) {
    const provider = providerFor(e.platform);
    let ev;
    try { ev = await recordEvent(provider, eventKey(e), e.type === "message" ? "message" : e.receipt, e, true); }
    catch { return NextResponse.json({ ok: false, code: "persist_failed" }, { status: 500 }); }       // nothing stored → ask Meta to redeliver
    if (ev.replay) { results.push({ status: "replay" }); continue; }
    try {
      const r = await processSocialEvent(e);
      await finishEvent(ev.id, provider, { ok: true, ignored: r.ignored });
      if (!r.ignored) await markConnected(provider);
      results.push({ status: r.ignored ? "ignored" : "processed" });
    } catch (err) {
      await finishEvent(ev.id, provider, { ok: false, error: (err as Error).message, attempts: ev.attempts });
      results.push({ status: "queued_for_retry" });
    }
  }
  return NextResponse.json({ ok: true, results });
}
