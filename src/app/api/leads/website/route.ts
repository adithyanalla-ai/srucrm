import { NextRequest, NextResponse } from "next/server";
import { websiteLeadSchema } from "@/lib/schemas";
import { clientIp, rateLimit } from "@/lib/server/api";
import { bearerOk, finishEvent, markConnected, recordEvent, verifyHmac } from "@/lib/server/webhooks";
import { ingestLead, websiteToIngest, type WebsiteSubmission } from "@/lib/server/ingest";
import { hasServiceRole } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Central website ingestion. Called SERVER-TO-SERVER by the landing page (CRM_LEAD_ENDPOINT + CRM_LEAD_TOKEN) — the token never reaches a browser.
 * Auth: `Authorization: Bearer <WEBSITE_INGEST_TOKEN>`; if `x-sru-signature` is sent and WEBSITE_WEBHOOK_SECRET is set it must also verify.
 * Idempotency: the landing page's submission_id (also sent as `Idempotency-Key`) is the unique event id; a replay is counted and never re-processed.
 */
export async function POST(req: NextRequest) {
  if (!hasServiceRole() || !process.env.WEBSITE_INGEST_TOKEN) return reply({ ok: false, code: "not_configured", message: "Website ingestion is not configured." }, 503);
  if (!rateLimit(`web:${clientIp(req)}`, 300, 60_000)) return reply({ ok: false, code: "rate_limited" }, 429);
  if (!bearerOk(req.headers.get("authorization"), process.env.WEBSITE_INGEST_TOKEN)) return reply({ ok: false, code: "unauthorized" }, 401);

  const raw = await req.text();
  if (raw.length > 30_000) return reply({ ok: false, code: "too_large" }, 413);
  const sig = req.headers.get("x-sru-signature");
  if (sig && process.env.WEBSITE_WEBHOOK_SECRET && !verifyHmac(raw, sig, process.env.WEBSITE_WEBHOOK_SECRET)) return reply({ ok: false, code: "bad_signature" }, 401);

  let json: unknown;
  try { json = JSON.parse(raw); } catch { return reply({ ok: false, code: "invalid_json" }, 400); }
  const parsed = websiteLeadSchema.safeParse({ ...(json as object), submission_id: (json as any)?.submission_id ?? req.headers.get("idempotency-key") });
  if (!parsed.success) return reply({ ok: false, code: "validation", message: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 422);
  const w = parsed.data;
  if (w._gotcha) return reply({ ok: true, ignored: true });                                  // honeypot: acknowledge silently
  if (!w.student_name && !w.mobile_number && !w.email) return reply({ ok: false, code: "validation", message: "A name, mobile number or email is required." }, 422);

  const ev = await recordEvent("WEBSITE", w.submission_id, w.enquiry_type, json, sig ? true : null);
  if (ev.replay) return reply({ ok: true, duplicate: true });
  try {
    const r = await ingestLead(websiteToIngest(w as unknown as WebsiteSubmission));
    await finishEvent(ev.id, "WEBSITE", { ok: true, leadId: r.lead_id });
    await markConnected("WEBSITE");
    return reply({ ok: true, duplicate: Boolean(r.duplicate_event), matched: Boolean(r.matched), lead_id: r.lead_id });
  } catch (e) {
    await finishEvent(ev.id, "WEBSITE", { ok: false, error: (e as Error).message, attempts: ev.attempts });
    // The submission is safely stored and the retry job will process it, so the sender must NOT need to resend.
    return reply({ ok: true, queued: true }, 202);
  }
}

export function GET() { return reply({ ok: true, endpoint: "website-ingestion", method: "POST" }); }
