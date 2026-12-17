import { NextRequest } from "next/server";
import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Assigns one chunk (≤ 500) of still-unassigned leads round-robin from `offset`. Leads that already have an owner are skipped, never reassigned. */
export const POST = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ lead_ids: z.array(z.string().uuid()).max(500), counsellor_ids: z.array(z.string().uuid()).min(1).max(100), offset: z.number().int().min(0).max(1_000_000).default(0) }), 60_000);
  return rpc(sb, "crm_distribute_unassigned_chunk", { p_lead_ids: b.lead_ids, p_counsellors: b.counsellor_ids, p_offset: b.offset });
});
