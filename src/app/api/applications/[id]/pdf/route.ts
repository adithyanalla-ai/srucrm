import { NextRequest, NextResponse } from "next/server";
import { authed, handler, rpc, ApiError } from "@/lib/server/api";
import { getObject, loadApp, putObject, renderApplicationPdf, type PdfKind } from "@/lib/applications/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;
/**
 * ?kind=snapshot  the official submitted PDF (stored copy; regenerated from the frozen submitted data if the stored copy is missing)
 * ?kind=current   (administrators) the submitted data with the CURRENT office-use review fields
 * ?kind=prefilled the fillable pre-filled form for offline completion (no DRAFT watermark; TEST watermark for fictional leads)
 * default         submitted → snapshot; draft → watermarked DRAFT PDF; offline awaiting form → prefilled
 */
export const GET = handler(async (req: NextRequest, { params }) => {
  const { id } = await params; const { sb, profile } = await authed();
  const a = await loadApp(sb, id);
  const asked = req.nextUrl.searchParams.get("kind");
  const submitted = !!a.submitted_data;
  let kind: PdfKind = asked === "prefilled" ? "prefilled" : asked === "current" && profile.role === "ADMIN" && submitted ? "current" : submitted ? "snapshot" : a.method === "OFFLINE" ? "prefilled" : "draft";
  if (a.method === "OFFLINE" && !submitted && kind === "draft") kind = "prefilled";
  let bytes: Uint8Array;
  if (kind === "snapshot" && a.pdf_snapshot_path && !a.is_test) { try { bytes = await getObject(a.pdf_snapshot_path); } catch { bytes = await renderApplicationPdf(sb, a, "snapshot"); } }
  else {
    bytes = await renderApplicationPdf(sb, a, kind);
    if (kind === "snapshot" && !a.pdf_snapshot_path) { try { const path = `${id}/snapshot/${Date.now()}.pdf`; await putObject(path, bytes, "application/pdf"); await rpc(sb, "crm_application_set_snapshot", { p_app: id, p_path: path }); } catch { /* regenerated next time */ } }
  }
  await rpc(sb, "crm_application_note_event", { p_app: id, p_event: kind === "prefilled" ? "PREFILLED_DOWNLOADED" : "PDF_DOWNLOADED" }).catch(() => undefined);
  if (!a.reference_number) throw new ApiError(409, "The application has no number yet.", "state");
  const name = `${a.reference_number}${a.is_test ? "-TEST" : kind === "draft" ? "-DRAFT" : ""}.pdf`;
  return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store", "Content-Length": String(bytes.byteLength) } });
});
