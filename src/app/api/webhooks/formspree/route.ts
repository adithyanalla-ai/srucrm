import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { websiteLeadSchema } from "@/lib/schemas";
import { clientIp, rateLimit } from "@/lib/server/api";
import { finishEvent, markConnected, recordEvent, safeEqual } from "@/lib/server/webhooks";
import { ingestLead, websiteToIngest, type WebsiteSubmission } from "@/lib/server/ingest";
import { hasServiceRole } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Optional Formspree → CRM forwarding (Formspree webhook, available on paid plans). Authenticate with a shared token in the URL query
 * (`?token=`) or the `x-formspree-token` header. Formspree posts the submission as JSON; the submission fields live either at the top
 * level or under `submission`. Uses the SAME submission_id as the direct ingestion path, so forwarding can never double-count.
 */
export async function POST(req: NextRequest) {
  const token = process.env.FORMSPREE_WEBHOOK_TOKEN;
  if (!hasServiceRole() || !token) return reply({ ok: false, code: "not_configured" }, 503);
  if (!rateLimit(`fs:${clientIp(req)}`, 120, 60_000)) return reply({ ok: false, code: "rate_limited" }, 429);
  const supplied = req.nextUrl.searchParams.get("token") ?? req.headers.get("x-formspree-token") ?? "";
  if (!safeEqual(supplied, token)) return reply({ ok: false, code: "unauthorized" }, 401);
  const raw = await req.text(); if (raw.length > 60_000) return reply({ ok: false }, 413);
  let json: any; try { json = JSON.parse(raw); } catch { return reply({ ok: false, code: "invalid_json" }, 400); }

  const fields = json?.submission ?? json?.data ?? json;
  // Submissions made before submission_id existed fall back to a stable fingerprint so retries still dedupe.
  const fallbackId = "fs-" + crypto.createHash("sha256").update(`${fields?.mobile_number}|${fields?.interested_program}|${fields?.enquiry_type}|${json?.submitted_at ?? fields?.submission_timestamp ?? ""}`).digest("hex").slice(0, 24);
  const parsed = websiteLeadSchema.safeParse({ ...fields, submission_id: fields?.submission_id ?? json?.id ?? fallbackId });
  if (!parsed.success) return reply({ ok: false, code: "validation" }, 422);
  const w = parsed.data;
  if (w._gotcha) return reply({ ok: true, ignored: true });

  // Same event id namespace as /api/leads/website ("WEBSITE") so the two delivery paths dedupe against each other.
  const ev = await recordEvent("FORMSPREE", w.submission_id, w.enquiry_type, json, true);
  if (ev.replay) return reply({ ok: true, duplicate: true });
  try {
    const r = await ingestLead(websiteToIngest(w as unknown as WebsiteSubmission));    // lead_enquiries (WEBSITE, submission_id) is unique → duplicate_event on the second path
    await finishEvent(ev.id, "FORMSPREE", { ok: true, leadId: r.lead_id });
    await markConnected("FORMSPREE");
    return reply({ ok: true, duplicate: Boolean(r.duplicate_event), lead_id: r.lead_id });
  } catch (e) {
    await finishEvent(ev.id, "FORMSPREE", { ok: false, error: (e as Error).message, attempts: ev.attempts });
    return reply({ ok: true, queued: true }, 202);
  }
}
