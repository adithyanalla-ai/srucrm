"use client";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { useScope, withScope } from "@/hooks/useScope";
import type { AppData } from "@/lib/applications/template";

export interface AppRow {
  id: string; lead_id: string; reference_number: string | null; method: "ONLINE" | "OFFLINE" | null; app_status: string | null; submitted_at: string | null; created_at: string; started_at: string | null;
  programme: string | null; document_status: string; eligibility_status: string; fee_status: string; completion_pct: number; assigned_counsellor: string | null; form_data: AppData;
  leads: { id: string; full_name: string; mobile: string | null; lead_code: string; stage: string; assigned_to: string | null; is_synthetic: boolean } | null;
}
export interface AppDoc { id: string; application_id: string; kind: string; file_name: string; mime: string; size_bytes: number; status: "PENDING" | "VERIFIED" | "REJECTED"; status_note: string | null; version: number; is_current: boolean; uploaded_at: string; uploaded_by: string | null; verified_by: string | null; verified_at: string | null; superseded_at: string | null }
export interface AppEvent { id: string; event: string; actor_id: string | null; details: Record<string, unknown>; created_at: string }
export interface AppStats { total_submitted: number; online_submitted: number; offline_received: number; drafts: number; awaiting_offline: number; under_review: number; documents_pending: number; approved: number; rejected: number; cancelled?: number; deletion_requests_pending?: number }

const COLS = "id, lead_id, reference_number, method, app_status, submitted_at, created_at, started_at, programme, document_status, eligibility_status, fee_status, completion_pct, assigned_counsellor, form_data";

/** Status shown in the table: legacy tracking rows (no workflow status) are labelled by whether they were ever submitted. */
export const effectiveStatus = (a: Pick<AppRow, "app_status" | "submitted_at">) => a.app_status ?? (a.submitted_at ? "SUBMITTED" : "TRACKED");

export function useApplicationList() {
  const { scope } = useScope();
  return useQuery({
    queryKey: ["applications", "list", scope],
    queryFn: async () => unwrap(await withScope(supabaseBrowser().from("applications").select(`${COLS}, leads!inner(id, full_name, mobile, lead_code, stage, assigned_to, is_synthetic)`), scope, "leads.is_synthetic")
      .not("started_at", "is", null).order("created_at", { ascending: false }).limit(1000)) as unknown as AppRow[],
  });
}
export function useApplicationStats() {
  const { scope } = useScope();
  return useQuery({ queryKey: ["application-stats", scope], queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_application_stats", { p_scope: scope })) as AppStats });
}
export function useApplication(id: string) {
  return useQuery({ queryKey: ["application", id], refetchOnMount: "always", queryFn: async () => unwrap(await supabaseBrowser().from("applications").select(`${COLS}, data_version, submitted_data, pdf_snapshot_path, review_remarks, payment_reference, reviewed_by, reviewed_at, offline_form_received_at, leads!inner(id, full_name, mobile, lead_code, stage, assigned_to, is_synthetic, acquisition_source)`).eq("id", id).maybeSingle()) as unknown as (AppRow & { data_version: number; submitted_data: AppData | null; pdf_snapshot_path: string | null; review_remarks: string | null; payment_reference: string | null; reviewed_by: string | null; reviewed_at: string | null; offline_form_received_at: string | null; leads: AppRow["leads"] & { acquisition_source: string } }) | null });
}
export function useApplicationDocs(id: string) {
  return useQuery({ queryKey: ["application-docs", id], queryFn: async () => unwrap(await supabaseBrowser().from("application_documents").select("*").eq("application_id", id).order("uploaded_at", { ascending: false })) as AppDoc[] });
}
export function useApplicationHistory(id: string) {
  return useQuery({ queryKey: ["application-history", id], queryFn: async () => unwrap(await supabaseBrowser().from("application_history").select("id, event, actor_id, details, created_at").eq("application_id", id).order("created_at", { ascending: false }).limit(100)) as AppEvent[] });
}
/** The application of one lead (null if none) — used on the lead page. */
export function useLeadApplication(leadId: string) {
  return useQuery({ queryKey: ["applications", "lead", leadId], queryFn: async () => unwrap(await supabaseBrowser().from("applications").select("id, reference_number, method, app_status, submitted_at, completion_pct").eq("lead_id", leadId).maybeSingle()) as { id: string; reference_number: string | null; method: string | null; app_status: string | null; submitted_at: string | null; completion_pct: number } | null });
}
export const appHref = (role: "ADMIN" | "COUNSELLOR", id: string) => `/${role === "ADMIN" ? "admin" : "counsellor"}/applications/${id}`;

export interface LeadDeletionRequest { id: string; application_id: string; reference_number: string | null; lead_code: string | null; student_name: string | null; requested_by_name: string | null; reason: string | null; status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "SUPERSEDED"; decided_by_name: string | null; decided_at: string | null; decision_note: string | null; created_at: string; is_test: boolean }
/** Requests to delete a student together with a draft application. RLS: administrators see all, a counsellor only their own. */
export function useLeadDeletionRequests() {
  return useQuery({ queryKey: ["lead-deletion-requests"], queryFn: async () => unwrap(await supabaseBrowser().from("lead_deletion_requests").select("id, application_id, reference_number, lead_code, student_name, requested_by_name, reason, status, decided_by_name, decided_at, decision_note, created_at, is_test").order("created_at", { ascending: false }).limit(40)) as LeadDeletionRequest[] });
}
