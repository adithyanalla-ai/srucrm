"use client";
import { useEffect, useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import { Dialog } from "@/components/ui/overlay";
import { Button, Field, Input, Skeleton } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useScope } from "@/hooks/useScope";
import { BULK_PHRASE, DELETE_CHUNK, canConfirmDelete, chunk, type DeletePreview } from "@/lib/leadDelete";

const LABELS: Record<string, string> = { enquiries: "enquiries", assignments: "assignment records", call_logs: "call logs", follow_ups: "follow-ups", status_history: "status history entries", notes: "notes", applications: "applications", notifications: "notifications", duplicate_review: "duplicate reviews", consent_records: "consent records", whatsapp_messages: "WhatsApp messages" };

/** Admin-only permanent deletion of one or many leads. Single and bulk share the same preview + execute backend. */
export function DeleteLeadsDialog({ open, onOpenChange, leadIds, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; leadIds: string[]; onDone?: () => void }) {
  const { scope } = useScope(); const inv = useInvalidateCrm(); const { toast } = useToast();
  const [preview, setPreview] = useState<DeletePreview>(); const [err, setErr] = useState<string>(); const [loading, setLoading] = useState(false); const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState(""); const [actOk, setActOk] = useState(false); const [reason, setReason] = useState("");
  const single = leadIds.length === 1;

  useEffect(() => {
    if (!open) return;
    setPreview(undefined); setErr(undefined); setTyped(""); setActOk(false); setReason(""); setLoading(true);
    let live = true;
    api<DeletePreview>("/api/admin/leads/delete-preview", "POST", { lead_ids: leadIds, scope })
      .then((p) => live && setPreview(p)).catch((e: Error) => live && setErr(e.message)).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async () => {
    if (!preview) return; setBusy(true);
    try {
      let deleted = 0;
      for (const ids of chunk(preview.eligible_ids, DELETE_CHUNK))                                   // only the ids the server declared eligible; the server re-checks each chunk
        deleted += (await api<{ deleted: number }>("/api/admin/leads/delete", "POST", { lead_ids: ids, scope, phrase: single ? "DELETE LEAD" : typed.trim(), confirm_activity: actOk, reason: reason.trim() || undefined })).deleted;
      inv(); onDone?.(); onOpenChange(false);
      toast("success", `${deleted} lead${deleted === 1 ? "" : "s"} permanently deleted${preview.protected ? ` · ${preview.protected} protected lead${preview.protected === 1 ? "" : "s"} kept` : ""}`);
    } catch (e) { inv(); toast("error", (e as Error).message); setBusy(false); return; }
    setBusy(false);
  };

  const deps = preview ? Object.entries(preview.will_delete ?? {}).filter(([k, v]) => k !== "leads" && k !== "repeat_enquiries" && Number(v) > 0) : [];
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)} title={single ? "Delete lead" : "Delete selected leads"} description="Permanent deletion — it cannot be undone through the CRM.">
      {loading && <div className="space-y-2"><Skeleton className="h-6 w-2/3" /><Skeleton className="h-24 w-full" /></div>}
      {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-danger">{err}</p>}
      {preview && (
        <div className="space-y-3 text-sm">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg bg-app-bg p-2"><div className="text-lg font-bold">{preview.selected}</div><div className="text-xs text-app-muted">Selected</div></div>
            <div className="rounded-lg bg-red-50 p-2"><div className="text-lg font-bold text-danger">{preview.eligible}</div><div className="text-xs text-app-muted">Will be deleted</div></div>
            <div className="rounded-lg bg-amber-50 p-2"><div className="text-lg font-bold text-warn">{preview.protected + preview.out_of_scope + preview.not_found}</div><div className="text-xs text-app-muted">Protected / skipped</div></div>
          </div>
          {preview.found === 0 && <p className="rounded-lg bg-amber-50 p-3 text-warn">The selected lead{single ? " no longer exists" : "s no longer exist"} — it may already have been deleted. Nothing to do.</p>}
          {preview.eligible > 0 && (
            <div className="space-y-1">
              <p><b>Counsellors affected:</b> {preview.counsellors_affected.length ? preview.counsellors_affected.map((c) => `${c.full_name} (${c.leads})`).join(", ") : "none"}{preview.unassigned ? ` · ${preview.unassigned} unassigned` : ""}</p>
              {preview.import_batches_affected > 0 && <p className="text-xs text-app-muted">{preview.import_batches_affected} import batch{preview.import_batches_affected === 1 ? "" : "es"} will be updated; Import History keeps the batch and the originally imported counts.</p>}
              {deps.length > 0 && <p><b>Also permanently removed:</b> {deps.map(([k, v]) => `${v} ${LABELS[k] ?? k}`).join(", ")}</p>}
              {preview.test_leads > 0 && <p className="text-xs text-app-muted">{preview.test_leads} fictional test lead{preview.test_leads === 1 ? "" : "s"} included.</p>}
            </div>
          )}
          {(preview.protected > 0 || preview.out_of_scope > 0) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3">
              <p className="font-semibold text-warn">{preview.protected + preview.out_of_scope} lead{preview.protected + preview.out_of_scope === 1 ? " is" : "s are"} protected and will NOT be deleted</p>
              <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs">{preview.protected_leads.map((l) => <li key={l.lead_code}><span className="font-mono">{l.lead_code}</span> {l.full_name} — {l.reasons.join("; ")}</li>)}</ul>
            </div>
          )}
          {preview.requires_activity_confirmation && (
            <label className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50/60 p-3 text-xs">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#FFC914]" checked={actOk} onChange={(e) => setActOk(e.target.checked)} />
              <span><b>{preview.activity_leads} production lead{preview.activity_leads === 1 ? " has" : "s have"} genuine activity</b> ({[...new Set(preview.activity_summary.flatMap((a) => a.has))].join(", ")}). I confirm this history may be permanently deleted.</span>
            </label>
          )}
          {preview.eligible > 0 && (
            <div className="space-y-2 rounded-lg border border-red-200 bg-red-50/50 p-3">
              <p className="flex items-start gap-2 text-xs"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />Deleted leads and their records are removed for good and cannot be restored through the CRM. Admissions and payment records are never deleted.</p>
              {!single && <Field label={`Type ${BULK_PHRASE} to confirm`}><Input value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} placeholder={BULK_PHRASE} /></Field>}
              <Field label="Reason (optional)"><Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. duplicate or wrong data" /></Field>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button>
            {preview.eligible > 0
              ? <Button variant="danger" disabled={!canConfirmDelete(preview, typed, actOk)} loading={busy} onClick={run}><Trash2 className="h-4 w-4" />Permanently delete {preview.eligible} lead{preview.eligible === 1 ? "" : "s"}</Button>
              : <p className="self-center text-xs text-app-muted">Nothing can be deleted from this selection.</p>}
          </div>
        </div>
      )}
    </Dialog>
  );
}
