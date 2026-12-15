import { authed, body, handler, rpc } from "@/lib/server/api";
import { counsellorPatchSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";
export const PATCH = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN"); const b = await body(req, counsellorPatchSchema);
  await rpc(sb, "crm_update_counsellor", { p_id: id, p_full_name: b.full_name ?? null, p_phone: b.phone ?? null, p_is_active: b.is_active ?? null, p_is_available: b.is_available ?? null, p_daily_capacity: b.daily_capacity ?? null });
  return { saved: true };
});
