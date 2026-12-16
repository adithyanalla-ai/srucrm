import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, authed, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Processes ONE bounded chunk (default 100 rows) and returns progress. Safe to call again after any interruption: rows already imported are never re-created. */
export const POST = handler(async (_req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = z.string().uuid().safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  return rpc(sb, "crm_import_process_chunk", { p_batch: id.data, p_limit: 100 });
});
