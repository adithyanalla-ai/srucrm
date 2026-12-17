import { NextResponse } from "next/server";
import { authed, handler } from "@/lib/server/api";
import { readTemplate } from "@/lib/applications/pdf";
import { TEMPLATE_FILENAME } from "@/lib/applications/template";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** The original, untouched fillable university form. Read-only: it creates no application, no history and no statistic. Signed-in users only. */
export const GET = handler(async () => {
  await authed();
  const bytes = readTemplate();
  return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${TEMPLATE_FILENAME}"`, "Cache-Control": "private, max-age=300", "Content-Length": String(bytes.byteLength) } });
});
