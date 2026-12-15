import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
import { STAGE_ENUM } from "@/lib/schemas";

export const dynamic = "force-dynamic";
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ stage: STAGE_ENUM.default("NEW_LEAD"), reason: z.string().trim().max(500).optional() }));
  await rpc(sb, "crm_reopen_lead", { p_lead: id, p_stage: b.stage, p_reason: b.reason ?? null });
  return { reopened: true };
});
