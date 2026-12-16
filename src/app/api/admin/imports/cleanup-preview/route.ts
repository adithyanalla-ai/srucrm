import { NextRequest } from "next/server";
import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Read-only preview of what deleting the imported leads of the selected batches would do. Deletes nothing. */
export const POST = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ batch_ids: z.array(z.string().uuid()).min(1).max(50) }), 5_000);
  return rpc(sb, "crm_import_cleanup_preview", { p_batches: b.batch_ids });
});
