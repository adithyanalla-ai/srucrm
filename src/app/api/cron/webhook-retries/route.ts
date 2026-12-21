import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { checkCronAuth, logCronAuthFailure } from "@/lib/server/cron-auth";
import { retryFailedWebhooks } from "@/lib/server/retries";
import { purgeStorageQueue } from "@/lib/server/storage-cleanup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Called every 5 minutes by Supabase Cron (pg_net) with `Authorization: Bearer $CRON_SECRET`. Safe to call repeatedly. */
async function run(req: NextRequest) {
  const auth = checkCronAuth(req.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) { logCronAuthFailure("webhook-retries", auth); return NextResponse.json({ ok: false, reason: auth.reason }, { status: auth.status }); }
  if (!hasServiceRole()) { console.warn(JSON.stringify({ event: "cron_not_configured", route: "webhook-retries", missing: "service_role" })); return NextResponse.json({ ok: false, reason: "not_configured" }, { status: 503 }); }
  const db = supabaseAdmin() as any;
  const log = await db.from("cron_job_runs").insert({ job: "webhook-retries:run" }).select("id").single();
  try {
    const out = { ...(await retryFailedWebhooks()), storage_cleanup: await purgeStorageQueue().catch(() => ({ claimed: 0, removed: 0, failed: 0 })) };      // also finishes the file removals of deleted draft applications
    if (log.data) await db.from("cron_job_runs").update({ status: "OK", finished_at: new Date().toISOString(), result: out }).eq("id", log.data.id);
    return NextResponse.json({ ok: true, ...out });
  } catch (e) {
    if (log.data) await db.from("cron_job_runs").update({ status: "FAILED", finished_at: new Date().toISOString(), error: (e as Error).message.slice(0, 1000) }).eq("id", log.data.id);
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
export const POST = run;
export const GET = run;
