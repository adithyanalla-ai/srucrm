import { authed, body, handler, rpc } from "@/lib/server/api";
import { followUpActionSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed(); const b = await body(req, followUpActionSchema);
  if (b.action === "complete") await rpc(sb, "crm_complete_follow_up", { p_id: id, p_note: b.note ?? null });
  if (b.action === "reschedule") await rpc(sb, "crm_reschedule_follow_up", { p_id: id, p_new_at: b.scheduled_at, p_reason: b.reason });
  if (b.action === "cancel") await rpc(sb, "crm_cancel_follow_up", { p_id: id, p_reason: b.reason ?? null });
  return { done: b.action };
});
