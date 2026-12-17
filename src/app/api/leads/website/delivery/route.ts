import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { clientIp, rateLimit } from "@/lib/server/api";
import { bearerOk } from "@/lib/server/webhooks";
import { hasServiceRole, supabaseAdmin } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (b: unknown, status = 200) => NextResponse.json(b, { status, headers: { "Cache-Control": "no-store" } });

const schema = z.object({
  submission_id: z.string().min(8).max(100), channel: z.enum(["CRM", "FORMSPREE"]), status: z.enum(["PENDING", "DELIVERED", "FAILED", "AMBIGUOUS"]),
  http_status: z.number().int().min(100).max(599).nullish(), error_class: z.string().max(40).nullish(), via: z.enum(["server", "browser", "retry", "manual"]).default("server"),
}).strict();

/**
 * The website reports whether its independent Formspree copy of a submission was delivered, failed or is ambiguous.
 * Server-to-server (same bearer as the ingestion endpoint). Only a fixed vocabulary is stored — never payloads, names, phones or response bodies.
 */
export async function POST(req: NextRequest) {
  if (!hasServiceRole() || !process.env.WEBSITE_INGEST_TOKEN) return reply({ ok: false, code: "not_configured" }, 503);
  if (!rateLimit(`webdel:${clientIp(req)}`, 600, 60_000)) return reply({ ok: false, code: "rate_limited" }, 429);
  if (!bearerOk(req.headers.get("authorization"), process.env.WEBSITE_INGEST_TOKEN)) return reply({ ok: false, code: "unauthorized" }, 401);
  const raw = await req.text(); if (raw.length > 2000) return reply({ ok: false, code: "too_large" }, 413);
  let parsed; try { parsed = schema.safeParse(JSON.parse(raw)); } catch { return reply({ ok: false, code: "invalid_json" }, 400); }
  if (!parsed.success) return reply({ ok: false, code: "validation" }, 422);
  const { error } = await (supabaseAdmin() as any).rpc("crm_record_delivery", { p: parsed.data });
  if (error) return reply({ ok: false, code: "failed" }, 500);
  return reply({ ok: true });
}
