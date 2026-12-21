"use client";
import { BLANK_FORM_URL } from "@/lib/applications/template";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Ban, CheckCircle2, Download, FileDown, FileText, History, Info, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, Field, Input, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useApplication, useApplicationHistory, effectiveStatus } from "@/hooks/useApplications";
import { nameOf, useDirectory } from "@/hooks/useData";
import { APP_STATUS_LABEL, OFFLINE_STATUS_ORDER } from "@/lib/applications/template";
import { fmtDateTime } from "@/lib/utils";
import { ApplicationWizard } from "./ApplicationWizard";
import { ApplicationReview } from "./ApplicationReview";
import { ApplicationDocuments } from "./ApplicationDocuments";
import { RemoveApplicationDialog } from "./RemoveApplicationDialog";

export const statusTone = (s: string) => ({ DRAFT: "neutral", AWAITING_FORM: "warn", SUBMITTED: "info", FORM_RECEIVED: "info", DOCUMENTS_PENDING: "warn", UNDER_REVIEW: "purple", APPROVED: "ok", REJECTED: "danger", WITHDRAWN: "neutral", TRACKED: "neutral" } as const)[s as "DRAFT"] ?? "neutral";
const VSTATUS: Record<string, string> = { NOT_STARTED: "Not started", PENDING: "Pending", VERIFIED: "Verified", REJECTED: "Rejected" };
const EVENT: Record<string, string> = { CREATED: "Application created", CANCELLED: "Application cancelled by an administrator", DRAFT_SAVED: "Draft saved", SUBMITTED: "Application submitted", DOCUMENT_UPLOADED: "Document uploaded", DOCUMENT_REPLACED: "Document replaced", DOCUMENT_VERIFIED: "Document verified", DOCUMENT_REJECTED: "Document rejected", DOCUMENT_PENDING: "Document set to pending", PDF_SNAPSHOT_CREATED: "Official PDF snapshot stored", PREFILLED_DOWNLOADED: "Pre-filled form downloaded", PDF_DOWNLOADED: "Application PDF downloaded", DOCUMENT_DOWNLOADED: "Document downloaded", BLANK_DOWNLOADED: "Blank form downloaded", REVIEW_UPDATE: "Review details updated", REVIEW_UNDER_REVIEW: "Marked under review", REVIEW_DOCUMENTS_PENDING: "Marked documents pending", REVIEW_APPROVE: "Approved", REVIEW_REJECT: "Rejected", REVIEW_WITHDRAW: "Withdrawn" };

function ReviewPanel({ id, a }: { id: string; a: NonNullable<ReturnType<typeof useApplication>["data"]> }) {
  const { toast } = useToast(); const inv = useInvalidateCrm(); const [busy, setBusy] = useState<string | null>(null);
  const [f, setF] = useState({ eligibility_status: a.eligibility_status, fee_status: a.fee_status, document_status: a.document_status, payment_reference: a.payment_reference ?? "", remarks: a.review_remarks ?? "" });
  const act = async (action: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return; setBusy(action);
    try { await api(`/api/applications/${id}/review`, "POST", { action, fields: { eligibility_status: f.eligibility_status, fee_status: f.fee_status, document_status: f.document_status, payment_reference: f.payment_reference, remarks: f.remarks } }); inv(); toast("success", "Saved"); }
    catch (e) { toast("error", (e as Error).message); } finally { setBusy(null); }
  };
  const sel = (k: "eligibility_status" | "fee_status" | "document_status", label: string) => <Field label={label}><Select value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{["NOT_STARTED", "PENDING", "VERIFIED", "REJECTED"].map((v) => <option key={v} value={v}>{VSTATUS[v]}</option>)}</Select></Field>;
  const done = ["APPROVED", "REJECTED", "WITHDRAWN"].includes(a.app_status ?? "");
  return (
    <Card className="space-y-3 p-4"><h3 className="flex items-center gap-2 text-sm font-bold"><ShieldCheck className="h-4 w-4 text-brand-accent" />Admissions office review</h3>
      <div className="grid gap-3 sm:grid-cols-3">{sel("document_status", "Document verification")}{sel("eligibility_status", "Eligibility")}{sel("fee_status", "Application fee")}</div>
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Payment reference (if applicable)"><Input maxLength={80} value={f.payment_reference} onChange={(e) => setF({ ...f, payment_reference: e.target.value })} /></Field><Field label="Remarks"><Textarea rows={2} maxLength={300} value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field></div>
      <div className="flex flex-wrap gap-2"><Button loading={busy === "UPDATE"} onClick={() => act("UPDATE")}>Save details</Button>
        {!done && <><Button loading={busy === "UNDER_REVIEW"} onClick={() => act("UNDER_REVIEW")}>Mark under review</Button><Button loading={busy === "DOCUMENTS_PENDING"} onClick={() => act("DOCUMENTS_PENDING")}>Documents pending</Button>
          <Button variant="primary" loading={busy === "APPROVE"} onClick={() => act("APPROVE", "Approve this application? Approval does not confirm the admission.")}><CheckCircle2 className="h-4 w-4" />Approve</Button>
          <Button variant="danger" loading={busy === "REJECT"} onClick={() => act("REJECT", "Reject this application?")}><XCircle className="h-4 w-4" />Reject</Button></>}</div>
      <p className="flex items-start gap-1.5 text-[11px] text-app-muted"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />Approving needs verified documents and eligibility. Approval is recorded separately and <b>never</b> confirms an admission — that remains the existing “Verify admission” step on the lead.</p></Card>
  );
}

export function ApplicationDetail({ id, role }: { id: string; role: "ADMIN" | "COUNSELLOR" }) {
  const router = useRouter(); const [removeOpen, setRemoveOpen] = useState(false);
  const admin = role === "ADMIN"; const q = useApplication(id); const hist = useApplicationHistory(id); const { data: dir } = useDirectory(); const base = admin ? "/admin" : "/counsellor";
  if (q.isLoading) return <div className="space-y-3"><Skeleton className="h-16 w-full" /><Skeleton className="h-72 w-full" /></div>;
  if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const a = q.data; if (!a) return <EmptyState title="Application not found" description="It may have been removed, or it belongs to another counsellor." action={<Link href={`${base}/applications`} className="text-sm font-semibold text-brand-accent">Back to applications</Link>} />;
  const status = effectiveStatus(a); const lead = a.leads; const submitted = !!a.submitted_data || !!a.submitted_at;
  const isDraft = a.method === "ONLINE" && a.app_status === "DRAFT"; const terminal = ["APPROVED", "REJECTED", "WITHDRAWN"].includes(status);
  return (
    <div className="space-y-4">
      <Link href={`${base}/applications`} className="inline-flex items-center gap-1 text-xs font-semibold text-app-muted hover:text-brand-accent"><ArrowLeft className="h-3.5 w-3.5" />Applications</Link>
      <Card className="p-4"><div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0"><p className="font-mono text-lg font-extrabold tracking-wide">{a.reference_number ?? "—"}</p>
          <p className="text-xs text-app-muted">Lead ID <span className="font-mono font-semibold" data-testid="lead-id">{lead?.lead_code}</span></p>
          <p className="mt-0.5 text-sm"><Link className="font-semibold hover:text-brand-accent" href={`${base}/leads/${lead?.id}`}>{lead?.full_name}</Link> · {a.programme ?? "programme not set"} · Counsellor: {nameOf(dir, lead?.assigned_to ?? null)}</p>
          <div className="mt-2 flex flex-wrap gap-1.5"><Badge tone={statusTone(status)} dot>{APP_STATUS_LABEL[status] ?? status}</Badge><Badge tone="neutral">{a.method === "ONLINE" ? "Online" : a.method === "OFFLINE" ? "Offline" : "Manual tracking"}</Badge>{lead?.is_synthetic && <Badge tone="orange">TEST — not for admission</Badge>}
            <Badge tone="neutral">Documents: {VSTATUS[a.document_status]}</Badge><Badge tone="neutral">Eligibility: {VSTATUS[a.eligibility_status]}</Badge><Badge tone="neutral">Fee: {VSTATUS[a.fee_status]}</Badge></div></div>
        <div className="flex flex-wrap gap-2">
          {a.method && <a className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border bg-white px-3.5 text-sm font-semibold hover:bg-slate-50" href={`/api/applications/${id}/pdf`}><FileDown className="h-4 w-4" />{submitted ? "Download application PDF" : isDraft ? "Download draft PDF" : "Download pre-filled form"}</a>}
          {admin && submitted && <a className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border bg-white px-3.5 text-sm font-semibold hover:bg-slate-50" href={`/api/applications/${id}/pdf?kind=current`} title="Submitted data with the current office-use review fields">Review copy</a>}
          <a className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border bg-white px-3.5 text-sm font-semibold hover:bg-slate-50" href={BLANK_FORM_URL}><Download className="h-4 w-4" />Download blank form</a>
          {status !== "WITHDRAWN" && (admin || !submitted) && <Button variant="danger" onClick={() => setRemoveOpen(true)} data-testid="remove-application">{submitted ? <Ban className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}{submitted ? "Cancel application" : "Delete application"}</Button>}
        </div></div>
        {status === "WITHDRAWN" && <p role="status" className="mt-3 rounded-lg bg-slate-50 p-2.5 text-xs text-app-muted"><b>Cancelled.</b> This application no longer counts as active; the submitted form, documents and history are kept for the record.</p>}</Card>
      <RemoveApplicationDialog appId={id} open={removeOpen} onOpenChange={setRemoveOpen} onDone={(r) => { if (r.action === "DELETED" || r.action === "DELETED_WITH_LEAD") router.push(`${base}/applications`); }} />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {isDraft ? (q.isFetchedAfterMount ? <ApplicationWizard key={id} appId={id} initial={a.form_data ?? {}} version={a.data_version} admin={admin} role={role} /> : <Skeleton className="h-96 w-full" />)   /* never start editing from a cached, possibly older copy: stale data would show old answers and carry an old version */
            : a.method === "OFFLINE" && !a.submitted_data ? (
              <Card className="space-y-4 p-4"><h2 className="text-base font-bold">Offline application</h2>
                <ol className="grid gap-2 sm:grid-cols-4">{OFFLINE_STATUS_ORDER.slice(0, 4).map((s, i) => { const reached = OFFLINE_STATUS_ORDER.indexOf(status) >= i; return <li key={s} className={`rounded-lg border p-2 text-xs font-semibold ${reached ? "border-brand-yellow bg-brand-cream" : "border-app-border text-app-muted"}`}><span className="block text-[10px] text-brand-accent">STEP {i + 1}</span>{APP_STATUS_LABEL[s]}</li>; })}</ol>
                <div className="rounded-lg bg-slate-50 p-3 text-sm"><p className="font-semibold">{status === "AWAITING_FORM" ? "Waiting for the completed form" : "Completed form on file"}</p>
                  <ol className="mt-1 list-decimal space-y-0.5 pl-5 text-xs text-app-muted"><li>Download the blank form or the pre-filled form (the student&apos;s CRM details are already typed in; it stays fillable).</li><li>Print or fill on screen; the student and guardian sign by hand.</li><li>Upload the scanned or photographed completed copy below (PDF, JPG or PNG, up to 4 MB).</li></ol>
                  <div className="mt-3 flex flex-wrap gap-2"><a className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-app-border bg-white px-2.5 text-xs font-semibold hover:bg-slate-50" href={BLANK_FORM_URL}><Download className="h-4 w-4" />Download blank application</a>
                    <a className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-app-border bg-white px-2.5 text-xs font-semibold hover:bg-slate-50" href={`/api/applications/${id}/pdf?kind=prefilled`}><FileText className="h-4 w-4" />Download pre-filled application</a></div></div>
                <ApplicationDocuments appId={id} canUpload={!terminal || admin} admin={admin} offline /></Card>
            ) : (
              <><Card className="p-4"><h2 className="mb-3 text-base font-bold">Submitted application</h2>{a.submitted_data ? <ApplicationReview data={a.submitted_data} /> : <p className="text-sm text-app-muted">{a.method === "OFFLINE" ? "The completed form was received as an uploaded copy — open it from the documents list." : "This application was tracked manually and has no form data."}</p>}</Card>
                <Card className="space-y-3 p-4"><h2 className="text-base font-bold">Documents</h2><ApplicationDocuments appId={id} canUpload={!terminal || admin} admin={admin} offline={a.method === "OFFLINE"} /></Card></>
            )}
        </div>
        <aside className="min-w-0 space-y-4">
          {admin && submitted && <ReviewPanel key={`${a.app_status}-${a.reviewed_at}-${a.document_status}-${a.eligibility_status}`} id={id} a={a} />}
          {!admin && <Card className="p-4 text-xs text-app-muted"><p className="mb-1 font-semibold text-brand-charcoal">Status: {APP_STATUS_LABEL[status] ?? status}</p>Document verification, eligibility, fee confirmation and approval are administrator decisions. You can complete drafts, upload documents and track progress here.{a.review_remarks && <p className="mt-2 rounded bg-slate-50 p-2 text-brand-charcoal">Office remarks: {a.review_remarks}</p>}</Card>}
          <Card className="p-4"><h3 className="mb-2 flex items-center gap-2 text-sm font-bold"><History className="h-4 w-4 text-brand-accent" />History</h3>
            {hist.isLoading ? <Skeleton className="h-20 w-full" /> : !hist.data?.length ? <p className="text-xs text-app-muted">No activity yet.</p> : <ol className="space-y-2 border-l border-app-border pl-3">{hist.data.map((e) => <li key={e.id} className="text-xs"><p className="font-semibold">{EVENT[e.event] ?? e.event.replace(/_/g, " ").toLowerCase()}{typeof e.details?.kind === "string" ? ` — ${e.details.kind}` : ""}</p><p className="text-app-muted">{nameOf(dir, e.actor_id)} · {fmtDateTime(e.created_at)}</p></li>)}</ol>}</Card>
        </aside>
      </div>
    </div>
  );
}
