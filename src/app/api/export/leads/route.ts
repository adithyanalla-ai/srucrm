import { NextRequest, NextResponse } from "next/server";
import { ApiError, authed, handler, json } from "@/lib/server/api";
import { applyLeadFilters, filtersFromParams } from "@/lib/leadQuery";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const COLS = ["lead_code","full_name","mobile","alternate_mobile","email","state","district","qualification","programme","admission_year","preferred_language","acquisition_source","acquisition_platform","latest_channel","campaign_name","stage","latest_call_outcome","priority","contact_attempts","last_contacted_at","next_follow_up_at","application_status","admission_status","closure_reason","consent_given","total_enquiries","created_at"];
const esc = (v: unknown) => { let s = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };   // neutralises spreadsheet formula injection

/** ADMIN-ONLY export of the (filtered) lead list. Counsellors can never export. Every export is written to the audit log. */
export const GET = handler(async (req: NextRequest) => {
  const { sb, profile } = await authed("ADMIN");
  const p = req.nextUrl.searchParams;
  let q = sb.from("leads").select(COLS.join(",")).order("created_at", { ascending: false }).limit(20000);
  q = applyLeadFilters(q, filtersFromParams(p)).is("deleted_at", null);
  const scope = (p.get("scope") ?? "PRODUCTION").toUpperCase();                 // production by default; test leads only on request
  if (scope !== "ALL") q = q.eq("is_synthetic", scope === "TEST");
  const { data, error } = await q;
  if (error) throw new ApiError(500, "Export failed. Nothing was exported.");
  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  if (hasServiceRole()) await supabaseAdmin().from("audit_logs").insert({ actor_id: profile.id, action: "LEADS_EXPORTED", entity: "lead", details: { rows: rows.length, filters: Object.fromEntries(p) } });
  const csv = [COLS.join(","), ...rows.map((r) => COLS.map((c) => esc(r[c])).join(","))].join("\r\n");
  return new NextResponse("﻿" + csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="sru-leads-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" } });
});
void json;
