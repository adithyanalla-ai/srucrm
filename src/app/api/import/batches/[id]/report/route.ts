import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, authed, handler, rpc } from "@/lib/server/api";
import { csvLine, withBom } from "@/lib/import/csv";
import { INSTRUCTION } from "@/lib/import/schema";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Row = { row_no: number; raw: string[] | null; status: string; errors: string[]; warnings: string[]; match_kind: string | null; in_file_dup_of: number | null; result: string | null; flagged: boolean; assigned: boolean; lead_code: string | null; error: string | null; attempts: number };

/** Downloadable CSVs (admin only). kind=report → full processing report; invalid → rows to correct, with instructions; failed → rows that failed processing. Every cell is formula-neutralised. */
export const GET = handler(async (req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = z.string().uuid().safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  const kind = z.enum(["report", "invalid", "failed"]).parse(req.nextUrl.searchParams.get("kind") ?? "report");
  const { data: batch } = await sb.from("import_batches").select("batch_code, headers, file_name").eq("id", id.data).maybeSingle();
  if (!batch) throw new ApiError(404, "Import not found.");
  const headers = (batch.headers as string[]) ?? [];
  const filter = kind === "invalid" ? "INVALID" : kind === "failed" ? "FAILED" : null;
  const lines: string[] = [];
  if (kind === "report") lines.push(csvLine(["Row", "Outcome", "Lead code", "Duplicate check", "Duplicate of row", "Sent to duplicate review", "Assigned", "Problems", "Notes"]));
  else lines.push(csvLine(["Row", "What to fix", "How to fix it", ...headers]));
  let after = 0;
  for (let guard = 0; guard < 40; guard++) {
    const rows = await rpc<Row[]>(sb, "crm_import_rows_page", { p_batch: id.data, p_after: after, p_limit: 500, p_filter: filter, p_raw: kind !== "report" });
    if (!rows.length) break;
    for (const r of rows) {
      if (kind === "report") {
        const outcome = r.status === "INVALID" ? "Invalid — skipped" : r.status === "FAILED" ? "Failed" : r.result === "NEW" ? "New lead created" : r.result === "MATCHED" ? "Existing student — repeat enquiry recorded"
          : r.result === "SKIPPED_EXISTING" ? "Skipped — existing student" : r.result === "SKIPPED_IN_FILE" ? "Skipped — repeated in this file" : r.status === "VALID" ? "Not processed yet" : r.status;
        lines.push(csvLine([r.row_no, outcome, r.lead_code ?? "", r.match_kind === "EXISTING" ? "Existing student" : r.match_kind === "REVIEW" ? "Shared contact, different name" : "New", r.in_file_dup_of ?? "", r.flagged ? "Yes" : "", r.assigned ? "Yes" : "", (r.errors ?? []).join("; ") || r.error || "", (r.warnings ?? []).join("; ")]));
      } else {
        const problems = [...(r.errors ?? []), ...(r.error ? [r.error] : [])];
        lines.push(csvLine([r.row_no, problems.join("; "), [...new Set(problems.map(INSTRUCTION))].join(" "), ...headers.map((_, i) => r.raw?.[i] ?? "")]));
      }
    }
    after = rows[rows.length - 1].row_no;
    if (rows.length < 500) break;
  }
  const name = `${batch.batch_code}-${kind}.csv`;
  return new NextResponse(withBom(lines.join("\r\n") + "\r\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
});
