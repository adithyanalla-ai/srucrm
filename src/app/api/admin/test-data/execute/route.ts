import { NextRequest } from "next/server";
import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Deletes the previewed fictional leads of ONE import batch in a single transaction. Needs the exact phrase and the count shown in the preview. */
export const POST = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ batch_id: z.string().uuid(), phrase: z.string().max(40), expected_leads: z.number().int().min(1).max(100000) }), 5_000);
  return rpc(sb, "crm_test_cleanup_execute", { p_batch: b.batch_id, p_phrase: b.phrase, p_expected: b.expected_leads });
});
