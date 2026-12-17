import { authed, handler, rpc, newRef, ApiError } from "@/lib/server/api";
import { validateApplication } from "@/lib/applications/template";
import { loadApp, putObject, renderApplicationPdf } from "@/lib/applications/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;
/** Validates the stored draft, submits it (idempotent), moves the lead to "application submitted" and stores the official PDF snapshot. */
export const POST = handler(async (_req, { params }) => {
  const { id } = await params; const { sb } = await authed();
  const a = await loadApp(sb, id);
  if (a.app_status === "DRAFT") {
    const problems = validateApplication(a.form_data);
    const n = Object.keys(problems).length;
    if (n) throw new ApiError(422, `${n} required field${n === 1 ? "" : "s"} still need attention. Review the application and complete them before submitting.`, "validation");
  }
  const r = await rpc<{ status: string; already_submitted: boolean; reference_number: string }>(sb, "crm_application_submit", { p_app: id, p_completion: 100 });
  // The submitted snapshot PDF. A storage problem must never undo a successful submission: the PDF can be regenerated from the frozen data on demand.
  let snapshot = false;
  try {
    const fresh = await loadApp(sb, id);
    if (fresh.submitted_data && !fresh.pdf_snapshot_path) {
      const bytes = await renderApplicationPdf(sb, fresh, "snapshot");
      const path = `${id}/snapshot/${Date.now()}.pdf`; await putObject(path, bytes, "application/pdf");
      await rpc(sb, "crm_application_set_snapshot", { p_app: id, p_path: path }); snapshot = true;
    } else snapshot = !!fresh.pdf_snapshot_path;
  } catch (e) { console.error(JSON.stringify({ evt: "snapshot_failed", ref: newRef(), op: "application_submit", stage: "snapshot", category: e instanceof ApiError ? e.code ?? "api" : "unknown" })); }
  return { ...r, snapshot };
});
