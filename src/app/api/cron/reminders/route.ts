import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { checkCronAuth, logCronAuthFailure } from "@/lib/server/cron-auth";
import { retryFailedWebhooks } from "@/lib/server/retries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Manual / fallback trigger (no longer scheduled by Vercel). Scheduling is done by Supabase Cron: supabase/migrations/0007_supabase_cron.sql.
 * Runs crm_run_reminders() and retries FAILED webhook events; both are idempotent. Auth: `Authorization: Bearer $CRON_SECRET`.
 */
async function run(req: NextRequest) {
  const auth = checkCronAuth(req.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) { logCronAuthFailure("reminders", auth); return NextResponse.json({ ok: false, reason: auth.reason }, { status: auth.status }); }
  if (!hasServiceRole()) { console.warn(JSON.stringify({ event: "cron_not_configured", route: "reminders", missing: "service_role" })); return NextResponse.json({ ok: false, reason: "not_configured" }, { status: 503 }); }
  const reminders = await supabaseAdmin().rpc("crm_run_reminders");
  const retries = await retryFailedWebhooks();
  return NextResponse.json({ ok: true, reminders: reminders.data, ...retries });
}
export const GET = run;
export const POST = run;
