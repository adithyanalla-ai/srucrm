import { authed, body, handler, rpc } from "@/lib/server/api";
import { applicationSchema } from "@/lib/schemas";

export const dynamic = "force-dynamic";
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed(); const b = await body(req, applicationSchema);
  await rpc(sb, "crm_update_application", { p_lead: id, p_fields: b });
  return { saved: true };
});
