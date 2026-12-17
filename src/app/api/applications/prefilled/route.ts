import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { authed, handler, ApiError } from "@/lib/server/api";
import { buildApplicationPdf } from "@/lib/applications/pdf";
import { prefillFromLead } from "@/lib/applications/prefill";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;
/** The fillable form pre-filled with ONE student's CRM details. Reads the lead through row-level security (counsellors: only their own leads) and creates no application, no number and no statistic. */
export const GET = handler(async (req: NextRequest) => {
  const { sb } = await authed();
  const id = z.string().uuid().safeParse(req.nextUrl.searchParams.get("lead_id")); if (!id.success) throw new ApiError(422, "Choose a student.", "validation");
  const { data: lead } = await sb.from("leads").select("full_name, mobile, alternate_mobile, email, state, district, programme, qualification, stream, preferred_language, acquisition_source, is_synthetic").eq("id", id.data).is("deleted_at", null).maybeSingle();
  if (!lead) throw new ApiError(404, "Lead not found or not assigned to you.", "not_found");
  const dateText = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date());
  const r = await buildApplicationPdf({ data: prefillFromLead(lead), applicationNo: "", dateText, watermark: lead.is_synthetic ? "TEST" : null, flatten: false });
  return new NextResponse(new Uint8Array(r.bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="SRU-Application-2027-28-prefilled.pdf"`, "Cache-Control": "no-store", "Content-Length": String(r.bytes.byteLength) } });
});
