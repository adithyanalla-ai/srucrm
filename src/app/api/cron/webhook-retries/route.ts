import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { bearerOk } from "@/lib/server/webhooks";
import { retryFailedWebhooks } from "@/lib/server/retries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Called every 5 minutes by Supabase Cron (pg_net) with `Authorization: Bearer $CRON_SECRET`. Safe to call repeatedly. */
async function run(req: NextRequest) {
  if (!hasServiceRole() || !process.env.CRON_SECRET) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!bearerOk(req.headers.get("authorization"), process.env.CRON_SECRET)) return NextResponse.json({ ok: false }, { status: 401 });
  const db = supabaseAdmin() as any;
  const log = await db.from("cron_job_runs").insert({ job: "webhook-retries:run" }).select("id").single();
  try {
    const out = await retryFailedWebhooks();
    if (log.data) await db.from("cron_job_runs").update({ status: "OK", finished_at: new Date().toISOString(), result: out }).eq("id", log.data.id);
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    if (log.data) await db.from("cron_job_runs").update({ status: "FAILED", finished_at: new Date().toISOString(), error: (e as Error).message.slice(0, 1000) }).eq("id", log.data.id);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
export const POST = run;
export const GET = run;
