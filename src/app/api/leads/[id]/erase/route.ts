import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Data-erasure workflow (student correction/deletion request). Anonymises personal data, keeps non-identifying audit trail. */
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ reason: z.string().trim().min(5).max(500), confirm: z.literal(true) }));
  await rpc(sb, "crm_erase_lead", { p_lead: id, p_reason: b.reason });
  return { erased: true };
});
