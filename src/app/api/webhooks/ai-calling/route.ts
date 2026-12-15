import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { normaliseIndianMobile } from "@/lib/phone";
import { clientIp, rateLimit } from "@/lib/server/api";
import { finishEvent, markConnected, recordEvent, verifyHmac } from "@/lib/server/webhooks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const evt = z.object({
  event_id: z.string().min(4).max(120),
  event: z.enum(["call.completed", "callback.requested", "call.summary"]),
  lead_id: z.string().uuid().optional(), mobile: z.string().optional(),
  external_call_id: z.string().max(120).optional(),
  outcome: z.enum(["CONNECTED","NOT_ANSWERED","BUSY","SWITCHED_OFF","WRONG_NUMBER","CALLBACK_REQUESTED","PARENT_DISCUSSION_REQUIRED","MORE_INFORMATION_REQUESTED","WHATSAPP_FOLLOWUP_REQUIRED"]).optional(),
  duration_seconds: z.number().int().min(0).optional(), summary: z.string().max(3000).optional(), callback_at: z.string().datetime({ offset: true }).optional(),
});

/**
 * Future AI-calling provider interface (call outcomes, summaries, callback requests). Inert until AI_CALLING_WEBHOOK_SECRET is set.
 * It records what the PROVIDER reports; the CRM never places or simulates calls itself.
 * Signature: `x-signature: sha256=<hex HMAC of raw body>`.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.AI_CALLING_WEBHOOK_SECRET;
  if (!hasServiceRole() || !secret) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!rateLimit(`ai:${clientIp(req)}`, 300, 60_000)) return NextResponse.json({ ok: false }, { status: 429 });
  const raw = await req.text();
  if (!verifyHmac(raw, req.headers.get("x-signature"), secret)) return NextResponse.json({ ok: false, code: "bad_signature" }, { status: 401 });
  const parsed = evt.safeParse(JSON.parse(raw || "{}"));
  if (!parsed.success) return NextResponse.json({ ok: false, code: "validation" }, { status: 422 });
  const e = parsed.data; const db = supabaseAdmin();
  const ev = await recordEvent("AI_CALLING", e.event_id, e.event, e, true);
  if (ev.replay) return NextResponse.json({ ok: true, duplicate: true });
  try {
    let leadId = e.lead_id ?? null;
    if (!leadId) { const m = normaliseIndianMobile(e.mobile); if (m) leadId = (await db.from("leads").select("id").eq("mobile", m).is("deleted_at", null).order("created_at").limit(1).maybeSingle()).data?.id ?? null; }
    if (!leadId) { await finishEvent(ev.id, "AI_CALLING", { ok: true, ignored: true }); return NextResponse.json({ ok: true, ignored: "lead not found" }); }
    const lead = (await db.from("leads").select("assigned_to, full_name").eq("id", leadId).single()).data!;
    if (e.outcome) {
      const { error } = await db.from("call_logs").insert({ lead_id: leadId, counsellor_id: null, outcome: e.outcome, duration_seconds: e.duration_seconds ?? null, notes: e.summary ?? null, source: "AI_CALLING", external_call_id: e.external_call_id ?? e.event_id });
      if (error && error.code !== "23505") throw new Error(error.message);
      await db.rpc("_log_activity", { p_lead: leadId, p_actor: null, p_kind: "CALL_LOGGED", p_summary: `AI calling provider reported: ${e.outcome.toLowerCase().replace(/_/g, " ")}`, p_meta: { event: e.event } });
    }
    if (e.callback_at) {
      await db.from("follow_ups").insert({ lead_id: leadId, counsellor_id: lead.assigned_to, type: "PHONE_CALL", scheduled_at: e.callback_at, notes: e.summary ?? "Callback requested during AI call", priority: "HIGH" });
      await db.rpc("_refresh_next_follow_up", { p_lead: leadId });
    }
    await finishEvent(ev.id, "AI_CALLING", { ok: true, leadId }); await markConnected("AI_CALLING");
    return NextResponse.json({ ok: true });
  } catch (err) {
    await finishEvent(ev.id, "AI_CALLING", { ok: false, error: (err as Error).message, attempts: ev.attempts });
    return NextResponse.json({ ok: true, queued: true }, { status: 202 });
  }
}
