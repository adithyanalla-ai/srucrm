import { authed, handler, rpc } from "@/lib/server/api";
import { retryFailedWebhooks } from "@/lib/server/retries";
import { hasServiceRole } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Administrator-controlled "retry now" for website enquiries that are waiting for, or have exhausted, automatic recovery.
 * The database function (admin-only, audited) makes them due; the same idempotent retry job used by Supabase Cron then ingests them immediately.
 * Duplicates are impossible: ingestion is idempotent on the submission id.
 */
export const POST = handler(async () => {
  const { sb } = await authed("ADMIN");
  const requeued = await rpc<number>(sb, "crm_website_requeue", {});
  const out = hasServiceRole() ? await retryFailedWebhooks() : { retried: 0, recovered: 0, failed: 0 };
  return { requeued, ...out };
});
