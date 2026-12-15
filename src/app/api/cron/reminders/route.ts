import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { bearerOk } from "@/lib/server/webhooks";
import { retryFailedWebhooks } from "@/lib/server/retries";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Manual / fallback trigger (no longer scheduled by Vercel). Scheduling is done by Supabase Cron: supabase/migrations/0007_supabase_cron.sql.
 * Runs crm_run_reminders() and retries FAILED webhook events; both are idempotent. Auth: `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(req: NextRequest) {
  if (!hasServiceRole() || !process.env.CRON_SECRET) return NextResponse.json({ ok: false, code: "not_configured" }, { status: 503 });
  if (!bearerOk(req.headers.get("authorization"), process.env.CRON_SECRET)) return NextResponse.json({ ok: false }, { status: 401 });
  const reminders = await supabaseAdmin().rpc("crm_run_reminders");
  const retries = await retryFailedWebhooks();
  return NextResponse.json({ ok: true, reminders: reminders.data, ...retries });
}
