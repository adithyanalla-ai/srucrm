"use client";
import { useState } from "react";
import { Check, Trash2, X } from "lucide-react";
import { Dialog } from "@/components/ui/overlay";
import { Button, Card, Field, Textarea } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { useLeadDeletionRequests, type LeadDeletionRequest } from "@/hooks/useApplications";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Pending requests to delete a student together with a draft application.
 * Administrators approve (the database re-checks every rule and deletes both atomically) or reject; a counsellor sees and can withdraw their own requests.
 */
export function LeadDeletionRequests({ admin }: { admin: boolean }) {
  const { data } = useLeadDeletionRequests(); const inv = useInvalidateCrm(); const { toast } = useToast();
  const [sel, setSel] = useState<LeadDeletionRequest | null>(null); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string>();
  const pending = (data ?? []).filter((r) => r.status === "PENDING");
  if (!pending.length) return null;
  const decide = async (r: LeadDeletionRequest, decision: "APPROVE" | "REJECT" | "WITHDRAW") => {
    setBusy(true); setErr(undefined);
    try {
      await api(`/api/applications/lead-deletion-requests/${r.id}`, "POST", { decision, note: note.trim() || undefined }); inv();
      toast("success", decision === "APPROVE" ? `${r.lead_code} and ${r.reference_number} deleted` : decision === "REJECT" ? "Request rejected — the student is kept" : "Request withdrawn");
      setSel(null); setNote("");
    } catch (e) { inv(); setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card className="border-amber-200 bg-amber-50/50 p-3" data-testid="lead-deletion-requests">
      <p className="mb-2 flex items-center gap-2 text-sm font-bold"><Trash2 className="h-4 w-4 text-warn" />Student deletion {admin ? "needs your approval" : "awaiting administrator approval"} ({pending.length})</p>
      <ul className="divide-y divide-amber-100">
        {pending.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm" data-testid={`ldr-${r.id}`}>
            <span className="min-w-0"><b>{r.student_name}</b> <span className="font-mono text-xs">{r.lead_code}</span> · <span className="font-mono text-xs">{r.reference_number}</span>
              <span className="block text-xs text-app-muted">{admin ? `Requested by ${r.requested_by_name ?? "a counsellor"} · ` : ""}{when(r.created_at)}{r.reason ? ` · “${r.reason}”` : ""}</span></span>
            {admin ? <Button size="sm" onClick={() => { setSel(r); setNote(""); setErr(undefined); }}>Review</Button>
              : <Button size="sm" disabled={busy} onClick={() => decide(r, "WITHDRAW")}>Withdraw</Button>}
          </li>))}
      </ul>
      {sel && (
        <Dialog open onOpenChange={(o) => !busy && !o && setSel(null)} title="Delete student with draft application?" description="Approving permanently deletes both. Rejecting keeps both." className="max-w-md">
          <div className="space-y-3 text-sm" data-testid="ldr-dialog">
            {err && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-danger">{err}</p>}
            <p><b>{sel.student_name}</b> <span className="font-mono text-xs">{sel.lead_code}</span> and application <span className="font-mono text-xs">{sel.reference_number}</span>. Requested by {sel.requested_by_name ?? "a counsellor"}{sel.reason ? ` — “${sel.reason}”` : ""}.</p>
            <p className="text-xs text-app-muted">Every rule is checked again when you approve: if the student gained any enquiry, call, message, payment or admission record, nothing is deleted. The Lead ID and application number are never reused.</p>
            <Field label="Note to the counsellor (optional)"><Textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <Button disabled={busy} onClick={() => setSel(null)}>Close</Button>
              <Button disabled={busy} onClick={() => decide(sel, "REJECT")}><X className="h-4 w-4" />Reject</Button>
              <Button variant="danger" loading={busy} onClick={() => decide(sel, "APPROVE")}><Check className="h-4 w-4" />Approve and delete</Button>
            </div>
          </div>
        </Dialog>)}
    </Card>
  );
}
