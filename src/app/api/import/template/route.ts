import { NextRequest, NextResponse } from "next/server";
import { authed, handler } from "@/lib/server/api";
import { templateCsv, templateXlsx } from "@/lib/import/template";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Generates the import template from the CRM's own column catalogue (xlsx with dropdowns + instructions, or csv). Fictional sample rows only. */
export const GET = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const format = req.nextUrl.searchParams.get("format") === "csv" ? "csv" : "xlsx";
  if (format === "csv") return new NextResponse(templateCsv(), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="sru-lead-import-template.csv"', "Cache-Control": "no-store" } });
  const { data } = await sb.from("user_profiles").select("full_name").eq("role", "COUNSELLOR").eq("is_active", true).order("full_name");
  const bytes = templateXlsx((data ?? []).map((d: { full_name: string }) => d.full_name));
  return new NextResponse(Buffer.from(bytes), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="sru-lead-import-template.xlsx"', "Cache-Control": "no-store" } });
});
