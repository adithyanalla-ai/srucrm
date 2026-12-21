import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
import { purgeStorageQueue } from "@/lib/server/storage-cleanup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** What deleting / cancelling would do, and whether the caller may. Read-only. Authorisation is decided in SQL (RLS-style ownership + role). */
export const GET = handler(async (_req, { params }) => {
  const { id } = await params; const { sb } = await authed();
  return rpc(sb, "crm_application_delete_preview", { p_app: id });
});

/**
 * Delete an unsubmitted application (administrators: any; counsellors: their own) or cancel a submitted one (administrators only, reason mandatory).
 * The database re-checks role, ownership, protected records (payments, admissions) and the confirmation reference — this route adds nothing the database does not enforce.
 */
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed();
  const b = await body(req, z.object({ action: z.enum(["DELETE", "CANCEL"]), reference: z.string().trim().max(40).default(""), reason: z.string().trim().max(300).optional() }), 2_000);
  const out = b.action === "DELETE"
    ? await rpc<{ files_queued: number }>(sb, "crm_application_delete", { p_app: id, p_reason: b.reason ?? null, p_expected_reference: b.reference })
    : await rpc<Record<string, unknown>>(sb, "crm_application_cancel", { p_app: id, p_reason: b.reason ?? null, p_expected_reference: b.reference });
  if (b.action === "DELETE") await purgeStorageQueue(25).catch(() => undefined);              // best effort now; the queue is retried by cron if storage was unreachable
  return out;
});
