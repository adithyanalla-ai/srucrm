"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, Ban, ShieldAlert, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badges";
import { Dialog } from "@/components/ui/overlay";
import { Button, Field, Skeleton, Textarea } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { APP_STATUS_LABEL } from "@/lib/applications/template";

export interface RemovalPreview {
  application_id: string; lead_id: string; lead_code: string; reference_number: string | null; student_name: string; status: string; method: string | null; programme: string | null;
  counsellor_name: string | null; documents: { kind: string; file_name: string; status: string; version: number; is_current: boolean }[]; document_count: number;
  verdict: "DELETE" | "CANCEL" | "PROTECTED" | "CANCELLED"; protection_reasons: string[]; can_act: boolean; block_reason: string | null; reason_required: boolean;
  consequences: string[]; lead_stage: string; lead_stage_after: string | null; is_test: boolean;
}
export const MIN_CANCEL_REASON = 10;
const KIND: Record<string, string> = { PHOTO: "Photograph", CLASS10: "Class 10 marksheet", CLASS12: "Class 12 marksheet", DIPLOMA_DEGREE: "Diploma / degree", TC: "Transfer certificate", MIGRATION: "Migration certificate", ID_PROOF: "ID proof", CATEGORY_CERT: "Category certificate", ENTRANCE_SCORECARD: "Entrance scorecard", OTHER: "Other", COMPLETED_FORM: "Completed form" };
const stage = (s: string | null) => (s ?? "").toLowerCase().replace(/_/g, " ");

/**
 * Confirmation for removing an application. The server decides what is allowed (role, ownership, payments, admissions); this dialog only shows its verdict.
 * Unsubmitted → "Delete application" (reason optional). Submitted → "Cancel application" (administrator, reason mandatory). Protected → explanation only.
 */
export function RemoveApplicationDialog({ appId, open, onOpenChange, onDone }: { appId: string; open: boolean; onOpenChange: (o: boolean) => void; onDone?: (r: { action: "DELETED" | "CANCELLED" }) => void }) {
  const inv = useInvalidateCrm(); const { toast } = useToast();
  const [pv, setPv] = useState<RemovalPreview>(); const [err, setErr] = useState<string>(); const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState(""); const [ok, setOk] = useState(false);

  useEffect(() => {
    if (!open) return; setPv(undefined); setErr(undefined); setReason(""); setOk(false); setLoading(true); let live = true;
    api<RemovalPreview>(`/api/applications/${appId}/removal`, "GET").then((p) => live && setPv(p)).catch((e: Error) => live && setErr(e.message)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [open, appId]);

  const cancel = pv?.verdict === "CANCEL"; const trimmed = reason.trim();
  const ready = !!pv?.can_act && ok && (!cancel || trimmed.length >= MIN_CANCEL_REASON);
  const run = async () => {
    if (!pv || !ready) return; setBusy(true);
    try {
      const r = await api<{ action: "DELETED" | "CANCELLED"; stage_after: string | null }>(`/api/applications/${appId}/removal`, "POST", { action: cancel ? "CANCEL" : "DELETE", reference: pv.reference_number ?? "", reason: trimmed || undefined });
      inv(); toast("success", cancel ? `Application ${pv.reference_number} cancelled` : `Application ${pv.reference_number ?? ""} deleted — the student lead was kept${r.stage_after ? ` (stage: ${stage(r.stage_after)})` : ""}`);
      onOpenChange(false); onDone?.(r);
    } catch (e) { inv(); setErr((e as Error).message); } finally { setBusy(false); }
  };

  const title = !pv ? "Remove application" : cancel ? "Cancel application" : pv.verdict === "DELETE" ? "Delete application" : pv.verdict === "CANCELLED" ? "Application already cancelled" : "Application is protected";
  const row = (k: string, v: React.ReactNode) => <div className="flex items-baseline justify-between gap-3 py-1"><dt className="shrink-0 text-xs text-app-muted">{k}</dt><dd className="min-w-0 break-words text-right text-sm font-semibold">{v}</dd></div>;
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)} title={title} description={cancel ? "A submitted application is cancelled, never erased." : "The student record is always kept."} className="max-w-lg">
      {loading && <div className="space-y-2"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-32 w-full" /></div>}
      {err && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-danger">{err}</p>}
      {pv && (
        <div className="space-y-3 text-sm" data-testid="remove-application-dialog">
          <dl className="divide-y divide-app-border rounded-lg border border-app-border bg-app-bg px-3 py-1">
            {row("Lead ID", <span className="font-mono">{pv.lead_code}</span>)}
            {row("Application no.", <span className="font-mono">{pv.reference_number ?? "—"}</span>)}
            {row("Student", pv.student_name)}
            {row("Status", <Badge tone="neutral" dot>{APP_STATUS_LABEL[pv.status] ?? pv.status}</Badge>)}
            {row("Responsible counsellor", pv.counsellor_name ?? "Unassigned")}
            {row("Documents", pv.document_count ? `${pv.document_count} file${pv.document_count === 1 ? "" : "s"}` : "None")}
          </dl>
          {pv.documents.length > 0 && <ul className="max-h-24 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-app-muted">{pv.documents.map((d, i) => <li key={i}>{KIND[d.kind] ?? d.kind} — {d.file_name}{!d.is_current ? " (earlier version)" : ""}{d.status === "VERIFIED" ? " · verified" : ""}</li>)}</ul>}
          {pv.is_test && <p className="text-xs text-app-muted">This is fictional test data.</p>}

          {(pv.verdict === "PROTECTED" || pv.verdict === "CANCELLED" || !pv.can_act) && (
            <div role="note" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs"><ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warn" /><span><b>{pv.verdict === "PROTECTED" ? "Protected record. " : "Not available. "}</b>{pv.block_reason}</span></div>
          )}
          {pv.can_act && (
            <>
              <div className="rounded-lg border border-red-200 bg-red-50/50 p-3">
                <p className="flex items-center gap-1.5 text-xs font-semibold text-danger"><AlertTriangle className="h-4 w-4" />What will happen</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">{pv.consequences.map((c, i) => <li key={i}>{c}</li>)}</ul>
              </div>
              <Field label={cancel ? `Reason for cancellation (required, at least ${MIN_CANCEL_REASON} characters)` : "Reason (optional)"}>
                <Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={cancel ? "e.g. Student withdrew; confirmed by phone" : "e.g. Started by mistake"} aria-required={cancel} />
              </Field>
              <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#FFC914]" checked={ok} onChange={(e) => setOk(e.target.checked)} />
                <span>I understand this {cancel ? "cancels" : "permanently deletes"} application <b className="font-mono">{pv.reference_number}</b> for <b>{pv.student_name}</b> ({pv.lead_code}).</span></label>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button disabled={busy} onClick={() => onOpenChange(false)}>{pv.can_act ? "Keep application" : "Close"}</Button>
            {pv.can_act && <Button variant="danger" disabled={!ready} loading={busy} onClick={run}>{cancel ? <Ban className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}{cancel ? "Cancel application" : "Delete application"}</Button>}
          </div>
        </div>
      )}
    </Dialog>
  );
}
