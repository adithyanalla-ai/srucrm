import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, authed, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";

/** Re-queues ONLY the rows that failed. Rows that already succeeded are untouched. */
export const POST = handler(async (_req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = z.string().uuid().safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  const requeued = await rpc<number>(sb, "crm_import_retry_failed", { p_batch: id.data });
  return { requeued };
});
