import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, authed, handler, rpc } from "@/lib/server/api";
import { normaliseRow } from "@/lib/import/schema";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const PAGE = 500;

/** Validates the next page of staged rows (call repeatedly; each call is short). When nothing is left to validate it finalises the batch summary. */
export const POST = handler(async (_req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = z.string().uuid().safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  const { data: batch } = await sb.from("import_batches").select("id, mapping, admission_year, status").eq("id", id.data).maybeSingle();
  if (!batch) throw new ApiError(404, "Import not found.");
  const rows = await rpc<{ row_no: number; raw: string[] }[]>(sb, "crm_import_rows_page", { p_batch: id.data, p_after: 0, p_limit: PAGE, p_filter: "PENDING", p_raw: true });
  if (rows.length) {
    const mapping = batch.mapping as Record<string, string>;
    const out = rows.map((r) => { const n = normaliseRow(r.raw, mapping, { admissionYear: batch.admission_year }); return { row_no: r.row_no, data: n.data, errors: n.errors, warnings: n.warnings }; });
    await rpc(sb, "crm_import_apply_validation", { p_batch: id.data, p_rows: out });
  }
  if (rows.length < PAGE) {
    const summary = await rpc(sb, "crm_import_finalize_validation", { p_batch: id.data });
    return { done: true, validated: rows.length, summary };
  }
  return { done: false, validated: rows.length };
});
