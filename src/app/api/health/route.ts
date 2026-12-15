import { NextResponse } from "next/server";
export const dynamic = "force-dynamic";
/** Liveness only — exposes no configuration detail and no student data. */
export function GET() { return NextResponse.json({ ok: true, service: "sru-admissions-crm" }, { headers: { "Cache-Control": "no-store" } }); }
