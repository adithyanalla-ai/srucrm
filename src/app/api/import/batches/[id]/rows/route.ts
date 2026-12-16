import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, authed, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";

/** Row-level review (admin only): a page of rows for a filter, e.g. INVALID, EXISTING, DUPLICATE, REVIEW, FAILED, ATTENTION. */
export const GET = handler(async (req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = z.string().uuid().safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  const p = req.nextUrl.searchParams;
  const filter = z.enum(["INVALID", "EXISTING", "DUPLICATE", "REVIEW", "FAILED", "ATTENTION"]).nullable().parse(p.get("filter") || null);
  const after = Math.max(0, Number(p.get("after")) || 0); const limit = Math.min(100, Math.max(1, Number(p.get("limit")) || 50));
  const rows = await rpc<Record<string, unknown>[]>(sb, "crm_import_rows_page", { p_batch: id.data, p_after: after, p_limit: limit, p_filter: filter, p_raw: true });
  return { rows };
});
