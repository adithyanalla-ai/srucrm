import { NextRequest } from "next/server";
import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Marks / un-marks every lead created by an import batch as test data (excluded from production KPIs, cannot be messaged). */
export const POST = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ batch_id: z.string().uuid(), is_test: z.boolean() }), 2_000);
  const leads = await rpc<number>(sb, "crm_set_batch_test_flag", { p_batch: b.batch_id, p_is_test: b.is_test });
  return { leads };
});
