import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ notes: z.string().trim().max(1000).optional(), override: z.boolean().optional() }));
  await rpc(sb, "crm_verify_admission", { p_lead: id, p_notes: b.notes ?? null, p_override: b.override ?? false });
  return { verified: true };
});
