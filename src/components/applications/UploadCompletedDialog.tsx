"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, FileUp, Plus, Trash2, UserPlus, UserSearch } from "lucide-react";
import { Dialog } from "@/components/ui/overlay";
import { Button, Field, Input, Select } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useDirectory } from "@/hooks/useData";
import { useScope } from "@/hooks/useScope";
import { appHref } from "@/hooks/useApplications";
import { ALLOWED_MIME, DOC_KINDS, MAX_UPLOAD_BYTES } from "@/lib/applications/template";
import { PROGRAMMES } from "@/lib/constants";
import { LeadPicker, OptionCard, type PickedLead } from "./CreateApplicationDialog";
import { uploadApplicationFile } from "./ApplicationDocuments";

type Match = { id: string; lead_code: string; full_name: string; mobile: string | null; application_id: string | null; reference_number: string | null };
type Created = { created?: boolean; duplicate?: boolean; hidden?: boolean; matches?: Match[]; application?: { id: string; reference_number: string } };
const okFile = (f: File | null) => (!f ? "Choose a file" : !(ALLOWED_MIME as readonly string[]).includes(f.type) ? "Only PDF, JPG or PNG files are accepted" : f.size > MAX_UPLOAD_BYTES ? "Files must be 4 MB or smaller" : f.size < 1 ? "The file is empty" : null);

/**
 * Records a COMPLETED offline form: pick (or register) the student, attach the completed PDF/scan and any supporting documents.
 * Nothing is created until “Record application” — and the files are checked in the browser first, so a bad file never leaves a half-made record.
 */
export function UploadCompletedDialog({ open, onOpenChange, role }: { open: boolean; onOpenChange: (o: boolean) => void; role: "ADMIN" | "COUNSELLOR" }) {
  const router = useRouter(); const { toast } = useToast(); const inv = useInvalidateCrm(); const { data: dir } = useDirectory(); const { scope } = useScope(); const admin = role === "ADMIN";
  const [mode, setMode] = useState<"choose" | "existing" | "new">("choose"); const [lead, setLead] = useState<PickedLead | null>(null);
  const [nw, setNw] = useState({ full_name: "", mobile: "", email: "", programme: "", assign: "auto" });
  const [form, setForm] = useState<File | null>(null); const [extra, setExtra] = useState<{ kind: string; file: File | null }[]>([]);
  const [busy, setBusy] = useState(false); const [step, setStep] = useState(""); const [dup, setDup] = useState<Created | null>(null); const formRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) { setMode("choose"); setLead(null); setNw({ full_name: "", mobile: "", email: "", programme: "", assign: "auto" }); setForm(null); setExtra([]); setBusy(false); setDup(null); } }, [open]);
  const counsellors = (dir ?? []).filter((u) => u.role === "COUNSELLOR" && u.is_active !== false);
  const mob = nw.mobile.replace(/\D/g, "").slice(-10);
  const newOk = nw.full_name.trim().length >= 2 && mob.length === 10 && /^[6-9]/.test(mob) && (!nw.email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(nw.email));
  const fileErrors = [okFile(form), ...extra.map((x) => (x.file ? okFile(x.file) : "Choose a file"))];
  const ready = !fileErrors.some(Boolean) && (mode === "existing" ? !!lead : mode === "new" ? newOk : false);

  const run = async (useLeadId?: string) => {
    setBusy(true); setDup(null);
    try {
      setStep("Registering the application…");
      const leadId = useLeadId ?? lead?.id;
      const res = await api<Created & { id?: string; reference_number?: string; existing?: boolean }>("/api/applications", "POST", leadId
        ? { lead_id: leadId, method: "OFFLINE" }
        : { method: "OFFLINE", student: { full_name: nw.full_name.trim(), mobile: mob, email: nw.email.trim() || undefined, programme: nw.programme || undefined, is_synthetic: admin && scope === "TEST" }, data: nw.programme ? { programme_applied: nw.programme } : {}, assign_to: admin && nw.assign !== "auto" && nw.assign !== "none" ? nw.assign : undefined, auto: admin && nw.assign === "auto" });
      if (res.duplicate) { setDup(res); setBusy(false); return; }
      const id = res.application?.id ?? res.id!; 
      setStep("Uploading the completed form…"); await uploadApplicationFile(id, "COMPLETED_FORM", form!, () => undefined);
      for (const [i, x] of extra.entries()) { setStep(`Uploading supporting document ${i + 1} of ${extra.length}…`); await uploadApplicationFile(id, x.kind, x.file!, () => undefined); }
      inv(); toast("success", "Offline application recorded as received"); onOpenChange(false); router.push(appHref(role, id));
    } catch (e) { inv(); toast("error", `${(e as Error).message} The student's application record exists — open it from the list to finish the upload.`); } finally { setBusy(false); setStep(""); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)} title="Upload completed application" description={mode === "choose" ? "Record a completed offline form: choose the student, then attach the scanned or filled form." : undefined} className="max-w-2xl">
      {mode === "choose" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <OptionCard icon={<UserSearch className="h-5 w-5" />} title="Existing student" text="Find a student already in the CRM." button="Search students" onClick={() => setMode("existing")} />
          <OptionCard primary icon={<UserPlus className="h-5 w-5" />} title="New student" text="Register the student together with this application." button="Add new student" onClick={() => setMode("new")} />
        </div>
      ) : (
        <div className="space-y-4">
          <button type="button" className="flex items-center gap-1 text-xs font-semibold text-brand-orange" onClick={() => { setMode("choose"); setLead(null); setDup(null); }} disabled={busy}><ArrowLeft className="h-3 w-3" />Change student</button>
          {mode === "existing" && (lead
            ? <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm"><span><b>{lead.full_name}</b> <span className="ml-1 font-mono text-xs text-app-muted">{lead.lead_code}</span></span><button className="text-xs font-semibold text-brand-orange" onClick={() => setLead(null)}>Change</button></div>
            : <LeadPicker role={role} onPick={setLead} />)}
          {mode === "new" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Student full name *"><Input value={nw.full_name} maxLength={120} onChange={(e) => setNw({ ...nw, full_name: e.target.value })} /></Field>
              <Field label="Mobile number *"><Input inputMode="tel" value={nw.mobile} maxLength={16} onChange={(e) => setNw({ ...nw, mobile: e.target.value })} /></Field>
              <Field label="Email (optional)"><Input type="email" value={nw.email} maxLength={120} onChange={(e) => setNw({ ...nw, email: e.target.value })} /></Field>
              <Field label="Programme (optional)"><Select value={nw.programme} onChange={(e) => setNw({ ...nw, programme: e.target.value })}><option value="">Not specified</option>{PROGRAMMES.filter((p) => p !== "Not sure yet").map((p) => <option key={p}>{p}</option>)}</Select></Field>
              {admin ? <Field label="Counsellor" className="sm:col-span-2"><Select value={nw.assign} onChange={(e) => setNw({ ...nw, assign: e.target.value })}><option value="auto">Assign automatically (distribution rules)</option><option value="none">Leave unassigned</option>{counsellors.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</Select></Field>
                : <p className="text-xs text-app-muted sm:col-span-2">The student will be assigned to you.</p>}
            </div>)}
          {(lead || mode === "new") && (
            <div className="space-y-3 rounded-xl border border-app-border p-3">
              <Field label="Completed application form * (PDF, JPG or PNG, up to 4 MB)"><input ref={formRef} type="file" accept="application/pdf,image/jpeg,image/png" className="block w-full text-sm" onChange={(e) => setForm(e.target.files?.[0] ?? null)} /></Field>
              {form && okFile(form) && <p role="alert" className="text-xs text-danger">{okFile(form)}</p>}
              {extra.map((x, i) => (
                <div key={i} className="flex flex-wrap items-end gap-2"><Select aria-label="Document type" className="w-56" value={x.kind} onChange={(e) => setExtra(extra.map((y, j) => (j === i ? { ...y, kind: e.target.value } : y)))}>{DOC_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label.replace(/ \(.*\)$/, "")}</option>)}</Select>
                  <input type="file" accept="application/pdf,image/jpeg,image/png" className="min-w-0 flex-1 text-sm" onChange={(e) => setExtra(extra.map((y, j) => (j === i ? { ...y, file: e.target.files?.[0] ?? null } : y)))} />
                  <Button size="sm" variant="ghost" aria-label="Remove document" onClick={() => setExtra(extra.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                  {x.file && okFile(x.file) && <p role="alert" className="basis-full text-xs text-danger">{okFile(x.file)}</p>}</div>))}
              {extra.length < 5 && <Button size="sm" onClick={() => setExtra([...extra, { kind: "CLASS12", file: null }])}><Plus className="h-4 w-4" />Add supporting document</Button>}
            </div>)}
          {dup && (
            <div className="rounded-xl border border-warn/40 bg-amber-50 p-3 text-sm"><p className="font-semibold">{dup.hidden ? "This student is already registered under another counsellor." : "This student may already be in the CRM."}</p>
              {dup.hidden ? <p className="mt-1 text-xs text-app-muted">Ask an administrator to assign the student to you or to record the form. Nothing was created.</p> :
                <ul className="mt-2 space-y-2">{(dup.matches ?? []).map((m) => <li key={m.id} className="flex items-center justify-between gap-2"><span className="min-w-0 truncate text-xs"><b>{m.full_name}</b> · <span className="font-mono">{m.lead_code}</span>{m.reference_number ? ` · ${m.reference_number}` : ""}</span><Button size="sm" variant="primary" onClick={() => { setLead({ id: m.id, full_name: m.full_name, lead_code: m.lead_code }); setMode("existing"); void run(m.id); }}>Use this student</Button></li>)}</ul>}</div>)}
          <div className="flex items-center justify-between gap-2"><p className="text-xs text-app-muted">{busy ? step : "Uploading marks the offline form as received and moves the student to Application Submitted."}</p>
            <Button variant="primary" loading={busy} disabled={!ready} onClick={() => run()}><FileUp className="h-4 w-4" />Record application</Button></div>
        </div>
      )}
    </Dialog>
  );
}
