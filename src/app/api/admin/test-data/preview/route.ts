import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, authed, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Read-only preview of what a test-data cleanup of one import batch would remove. Admin only; deletes nothing. */
export const GET = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const id = z.string().uuid().safeParse(req.nextUrl.searchParams.get("batch")); if (!id.success) throw new ApiError(422, "Choose an import batch.");
  return rpc(sb, "crm_test_cleanup_preview", { p_batch: id.data });
});
