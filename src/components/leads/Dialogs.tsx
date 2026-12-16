"use client";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "@/components/ui/overlay";
import { Button, Select, Textarea, Field, Input, Spinner } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useAssign, useInvalidateCrm, useUpdateLead } from "@/hooks/useLeadActions";
import { CLOSURE_REASONS, STAGE_MAP, type Stage } from "@/lib/constants";
import { useRpc } from "@/hooks/useData";
import { useScope } from "@/hooks/useScope";
import { cn } from "@/lib/utils";

export interface TeamRow { id: string; full_name: string; email: string; phone: string | null; is_active: boolean; is_available: boolean; daily_capacity: number; assigned_today: number; assigned_today_production?: number; assigned_today_test?: number; total_assigned: number; uncontacted: number; followups_due: number; overdue: number; interested: number; qualified: number; applications: number; confirmed: number }
export const useTeam = (enabled = true) => {
  const { scope } = useScope();
  return useRpc<TeamRow[]>(["team", "snapshot", scope], "crm_team_snapshot", { p_scope: scope }, enabled);
};

/** Assign one or many leads. Shows each counsellor's live workload; unavailable/deactivated counsellors cannot be chosen. */
export function AssignDialog({ open, onOpenChange, leadIds, onDone, reassign }: { open: boolean; onOpenChange: (o: boolean) => void; leadIds: string[]; onDone?: () => void; reassign?: boolean }) {
  const { data: team, isLoading } = useTeam(open);
  const [picked, setPicked] = useState<string[]>([]); const [reason, setReason] = useState("");
  const assign = useAssign();
  const eligible = (team ?? []).filter((t) => t.is_active && t.is_available);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const submit = () => assign.mutate({ lead_ids: leadIds, ...(picked.length > 1 ? { counsellor_ids: picked } : { counsellor_id: picked[0] }), reason: reason || undefined }, { onSuccess: () => { setPicked([]); setReason(""); onOpenChange(false); onDone?.(); } });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={reassign ? "Reassign lead" : `Assign ${leadIds.length} lead${leadIds.length > 1 ? "s" : ""}`}
      description={picked.length > 1 ? `Leads will be distributed evenly across ${picked.length} counsellors.` : "Choose a counsellor. Select several to distribute evenly."} className="max-w-lg">
      {isLoading ? <div className="flex justify-center py-8"><Spinner /></div> : (
        <div className="space-y-3">
          <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
            {(team ?? []).filter((t) => t.is_active).map((t) => {
              const off = !t.is_available; const on = picked.includes(t.id); const full = t.assigned_today >= t.daily_capacity;
              return (
                <li key={t.id}>
                  <label className={cn("flex cursor-pointer items-center gap-3 rounded-lg border p-2.5 transition", on ? "border-brand-orange bg-orange-50" : "border-app-border hover:bg-slate-50", off && "cursor-not-allowed opacity-50")}>
                    <input type="checkbox" className="h-4 w-4 accent-[#F58220]" checked={on} disabled={off} onChange={() => toggle(t.id)} />
                    <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{t.full_name}{off && <span className="ml-2 text-[11px] font-medium text-warn">Unavailable</span>}</span>
                      <span className="block text-xs text-app-muted">{t.total_assigned} assigned · {t.uncontacted} uncontacted · {t.overdue} overdue</span></span>
                    <span className={cn("text-right text-[11px] font-semibold", full ? "text-danger" : "text-app-muted")}>{t.assigned_today}/{t.daily_capacity}<br /><span className="font-normal">today{(t.assigned_today_test ?? 0) > 0 && t.assigned_today_production !== undefined && t.assigned_today === t.assigned_today_production ? ` · +${t.assigned_today_test} test` : ""}</span></span>
                  </label>
                </li>
              );
            })}
            {!eligible.length && !isLoading && <li className="rounded-lg bg-amber-50 p-3 text-xs text-warn">No counsellor is available. Mark a counsellor available on the Counsellors page.</li>}
          </ul>
          <Field label={reassign ? "Reason for reassignment (kept in the history)" : "Note (optional)"}><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} /></Field>
          <div className="flex justify-end gap-2 pt-1"><Button onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" disabled={!picked.length} loading={assign.isPending} onClick={submit}>{picked.length > 1 ? "Distribute" : "Assign"}</Button></div>
        </div>
      )}
    </Dialog>
  );
}

export function ClosureDialog({ open, onOpenChange, stage, onConfirm, loading }: { open: boolean; onOpenChange: (o: boolean) => void; stage: Stage; onConfirm: (reason: string) => void; loading?: boolean }) {
  const [choice, setChoice] = useState(""); const [other, setOther] = useState("");
  const reason = choice === "Other" ? other.trim() : choice;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`Mark as ${STAGE_MAP[stage]?.label}`} description="A closure reason is required and is kept in the lead's permanent history.">
      <div className="space-y-3">
        <Field label="Reason"><Select value={choice} onChange={(e) => setChoice(e.target.value)} autoFocus><option value="">Select a reason…</option>{CLOSURE_REASONS.map((r) => <option key={r}>{r}</option>)}</Select></Field>
        {choice === "Other" && <Field label="Describe the reason"><Textarea value={other} onChange={(e) => setOther(e.target.value)} maxLength={300} /></Field>}
        <div className="flex justify-end gap-2"><Button onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="danger" disabled={reason.length < 3} loading={loading} onClick={() => onConfirm(reason)}>Confirm</Button></div>
      </div>
    </Dialog>
  );
}

export function VerifyAdmissionDialog({ open, onOpenChange, leadId, name, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; leadId: string; name: string; onDone?: () => void }) {
  const inv = useInvalidateCrm(); const { toast } = useToast(); const [notes, setNotes] = useState(""); const [override, setOverride] = useState(false); const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api(`/api/leads/${leadId}/verify`, "POST", { notes: notes || undefined, override }),
    onSuccess: () => { inv(); toast("success", `Admission verified for ${name}`); setErr(null); onOpenChange(false); onDone?.(); },
    onError: (e: Error) => setErr(e.message),
  });
  return (
    <Dialog open={open} onOpenChange={(o) => { setErr(null); onOpenChange(o); }} title="Verify admission" description={`Confirming ${name}'s admission is final, is recorded against your name and updates every dashboard.`}>
      <div className="space-y-3">
        {err && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-danger">{err}</div>}
        <Field label="Verification note"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} placeholder="Documents, eligibility and fee checked…" /></Field>
        {err && /verified/i.test(err) && <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 accent-[#F58220]" checked={override} onChange={(e) => setOverride(e.target.checked)} />Override: confirm even though documents, eligibility or fee are not all marked Verified (recorded in the audit log).</label>}
        <div className="flex justify-end gap-2"><Button onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Verify admission</Button></div>
      </div>
    </Dialog>
  );
}

/** Inline stage editor. Closing requires a reason; Admission Confirmed is admin-only and goes through verification. */
export function StageSelect({ lead, admin, compact }: { lead: { id: string; stage: Stage; version: number; full_name: string }; admin: boolean; compact?: boolean }) {
  const [pending, setPending] = useState<Stage | null>(null); const [verify, setVerify] = useState(false);
  const upd = useUpdateLead(); const locked = !admin && (lead.stage === "ADMISSION_CONFIRMED" || ["NOT_INTERESTED", "NOT_ELIGIBLE", "INVALID_LEAD", "CLOSED"].includes(lead.stage));
  const closing = (s: Stage) => ["NOT_INTERESTED", "NOT_ELIGIBLE", "INVALID_LEAD", "CLOSED"].includes(s);
  const choose = (s: Stage) => {
    if (s === lead.stage) return;
    if (s === "ADMISSION_CONFIRMED") { setVerify(true); return; }
    if (closing(s)) { setPending(s); return; }
    upd.mutate({ id: lead.id, expected_version: lead.version, stage: s });
  };
  return (
    <>
      <div className="relative" onClick={(e) => e.stopPropagation()}>
        <Select aria-label={`Status for ${lead.full_name}`} disabled={locked || upd.isPending} value={lead.stage} onChange={(e) => choose(e.target.value as Stage)} className={cn("h-8 min-w-[9.5rem] text-xs font-semibold", compact && "h-7")}>
          {Object.values(STAGE_MAP).map((s) => <option key={s.value} value={s.value} disabled={s.value === "ADMISSION_CONFIRMED" && !admin}>{s.label}</option>)}
        </Select>
        {upd.isPending && <Spinner className="absolute -right-5 top-2" />}
      </div>
      {pending && <ClosureDialog open onOpenChange={(o) => !o && setPending(null)} stage={pending} loading={upd.isPending} onConfirm={(reason) => upd.mutate({ id: lead.id, expected_version: lead.version, stage: pending, closure_reason: reason }, { onSuccess: () => setPending(null) })} />}
      {verify && <VerifyAdmissionDialog open onOpenChange={setVerify} leadId={lead.id} name={lead.full_name} />}
    </>
  );
}
