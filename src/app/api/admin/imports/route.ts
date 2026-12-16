import { authed, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Manage Imports: every import batch with live lead metrics, cleanup status and test/production classification. Administrators only. */
export const GET = handler(async () => { const { sb } = await authed("ADMIN"); return rpc(sb, "crm_import_batches_overview", {}); });
