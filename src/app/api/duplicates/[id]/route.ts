import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN"); const b = await body(req, z.object({ action: z.enum(["MERGE", "DISMISS"]) }));
  await rpc(sb, "crm_resolve_duplicate", { p_id: id, p_action: b.action });
  return { resolved: b.action };
});
