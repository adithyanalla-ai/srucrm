import "server-only";
import { storageConfigured, getObject } from "./storage";
export * from "./storage";
import { ApiError } from "@/lib/server/api";
// ───────────────────────────── loading an application for PDF / API use ─────────────────────────────
import type { supabaseServer } from "@/lib/supabase/server";
import { buildApplicationPdf, type OfficeData } from "./pdf";
import type { AppData } from "./template";
type Sb = Awaited<ReturnType<typeof supabaseServer>>;

export interface LoadedApp {
  id: string; lead_id: string; reference_number: string | null; method: string | null; app_status: string | null; form_data: AppData; submitted_data: AppData | null; submitted_at: string | null;
  created_at: string; pdf_snapshot_path: string | null; document_status: string; eligibility_status: string; fee_status: string; payment_reference: string | null; review_remarks: string | null;
  reviewed_by: string | null; reviewed_at: string | null; assigned_counsellor: string | null; is_test: boolean; lead: { full_name: string; lead_code: string; assigned_to: string | null };
}
/** Row-level security decides visibility: a counsellor asking for another counsellor's application simply gets "not found". */
export async function loadApp(sb: Sb, id: string): Promise<LoadedApp> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(404, "Application not found.", "not_found");
  const { data, error } = await sb.from("applications").select("id, lead_id, reference_number, method, app_status, form_data, submitted_data, submitted_at, created_at, pdf_snapshot_path, document_status, eligibility_status, fee_status, payment_reference, review_remarks, reviewed_by, reviewed_at, assigned_counsellor, leads!inner(full_name, lead_code, assigned_to, is_synthetic, deleted_at)").eq("id", id).maybeSingle();
  if (error) throw new ApiError(500, "The application could not be loaded.", "db");
  const l = (data as unknown as { leads: { full_name: string; lead_code: string; assigned_to: string | null; is_synthetic: boolean; deleted_at: string | null } } | null)?.leads;
  if (!data || !l || l.deleted_at) throw new ApiError(404, "Application not found.", "not_found");
  return { ...(data as unknown as LoadedApp), is_test: l.is_synthetic, lead: { full_name: l.full_name, lead_code: l.lead_code, assigned_to: l.assigned_to } };
}

const ist = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(iso)) : "";
export const istDate = ist;

export async function officeFor(sb: Sb, a: LoadedApp, includeReview: boolean): Promise<OfficeData> {
  const ids = [a.lead.assigned_to, a.assigned_counsellor, a.reviewed_by].filter(Boolean) as string[];
  const { data: dir } = ids.length ? await sb.from("user_directory").select("id, full_name").in("id", ids) : { data: [] };
  const nm = (id: string | null) => (dir ?? []).find((x: { id: string; full_name: string }) => x.id === id)?.full_name;
  const o: OfficeData = { counsellor: nm(a.lead.assigned_to) ?? nm(a.assigned_counsellor) };
  const submitted = !!a.submitted_at || ["SUBMITTED", "FORM_RECEIVED", "DOCUMENTS_PENDING", "UNDER_REVIEW", "APPROVED", "REJECTED"].includes(a.app_status ?? "");
  if (!includeReview || !submitted) return o;
  o.status = a.app_status === "UNDER_REVIEW" ? "UNDER_REVIEW" : a.app_status === "APPROVED" ? "APPROVED" : a.app_status === "REJECTED" ? "REJECTED" : a.app_status === "WITHDRAWN" ? "WITHDRAWN" : "RECEIVED";
  o.eligibility = a.eligibility_status === "VERIFIED" ? "ELIGIBLE" : a.eligibility_status === "REJECTED" ? "NOT_ELIGIBLE" : "PENDING";
  o.documents = a.document_status === "VERIFIED" ? "VERIFIED" : a.document_status === "REJECTED" ? "INCOMPLETE" : "PENDING";
  o.fee = a.fee_status === "VERIFIED" ? "RECEIVED" : a.fee_status === "PENDING" ? "PENDING" : undefined;
  if (a.reviewed_by) { o.verifiedBy = nm(a.reviewed_by); o.reviewedOn = ist(a.reviewed_at); }
  o.paymentRef = a.payment_reference ?? undefined; o.remarks = a.review_remarks ?? undefined;
  return o;
}

export async function currentPhoto(sb: Sb, appId: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
  const { data } = await sb.from("application_documents").select("storage_path, mime").eq("application_id", appId).eq("kind", "PHOTO").eq("is_current", true).maybeSingle();
  if (!data || data.mime === "application/pdf" || !storageConfigured()) return null;
  try { return { bytes: await getObject(data.storage_path), mime: data.mime }; } catch { return null; }
}
export async function uploadedKinds(sb: Sb, appId: string): Promise<string[]> {
  const { data } = await sb.from("application_documents").select("kind").eq("application_id", appId).eq("is_current", true);
  return (data ?? []).map((x: { kind: string }) => x.kind);
}

export type PdfKind = "snapshot" | "current" | "prefilled" | "draft";
/** One place that decides what a downloaded application PDF contains. */
export async function renderApplicationPdf(sb: Sb, a: LoadedApp, kind: PdfKind): Promise<Uint8Array> {
  const submitted = !!a.submitted_data;
  const data = (kind === "snapshot" || kind === "current") && a.submitted_data ? a.submitted_data : a.form_data;
  const offlinePrint = kind === "prefilled";
  const watermark = a.is_test ? "TEST" : (!submitted && !offlinePrint ? "DRAFT" : null);
  const r = await buildApplicationPdf({
    data, applicationNo: a.reference_number ?? "", dateText: istDate(a.created_at), watermark, flatten: !offlinePrint,
    office: await officeFor(sb, a, kind === "current"), photo: await currentPhoto(sb, a.id), uploadedDocKinds: await uploadedKinds(sb, a.id),
  });
  return r.bytes;
}
