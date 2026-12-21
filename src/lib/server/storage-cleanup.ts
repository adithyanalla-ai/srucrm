import "server-only";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { BUCKET } from "@/lib/applications/storage";

const SAFE_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_./-]+$/;

/**
 * Removes the stored files of deleted draft applications. The paths were queued in the SAME database transaction as the deletion
 * (`storage_cleanup_queue`), so a storage outage can delay a removal but can never orphan a file: unfinished rows are retried here
 * (immediately after a deletion and on every Supabase-Cron run). Only paths inside the private documents bucket that start with an
 * application id are ever removed; nothing else is touched. Never logs a path or a file name.
 */
export async function purgeStorageQueue(limit = 50): Promise<{ claimed: number; removed: number; failed: number }> {
  if (!hasServiceRole()) return { claimed: 0, removed: 0, failed: 0 };
  const db = supabaseAdmin();
  const claimed = await db.rpc("crm_storage_cleanup_claim", { p_limit: limit });
  if (claimed.error) return { claimed: 0, removed: 0, failed: 0 };
  const rows = (claimed.data ?? []) as { id: string; bucket: string; path: string }[];
  let removed = 0, failed = 0; const done: string[] = [];
  for (const r of rows) {
    if (r.bucket !== BUCKET || !SAFE_PATH.test(r.path) || r.path.includes("..")) { failed++; await db.rpc("crm_storage_cleanup_fail", { p_id: r.id, p_error: "refused path" }); continue; }
    const { error } = await db.storage.from(BUCKET).remove([r.path]);                         // removing a path that no longer exists is not an error
    if (error) { failed++; await db.rpc("crm_storage_cleanup_fail", { p_id: r.id, p_error: error.message ?? "storage error" }); } else { removed++; done.push(r.id); }
  }
  if (done.length) await db.rpc("crm_storage_cleanup_done", { p_ids: done });
  return { claimed: rows.length, removed, failed };
}
