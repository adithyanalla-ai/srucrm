"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, CloudOff, Download, Save, Send, UserCheck } from "lucide-react";
import { Button, Field, Input, Select } from "@/components/ui/primitives";
import { Dialog } from "@/components/ui/overlay";
import { Badge } from "@/components/ui/badges";
import { useDirectory } from "@/hooks/useData";
import { useScope } from "@/hooks/useScope";
import { appHref } from "@/hooks/useApplications";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { supabaseBrowser } from "@/lib/supabase/client";
import { PROGRAMMES, INDIAN_STATES } from "@/lib/constants";
import { FIELDS, QUAL_ROWS, STEPS, completionPercent, firstProblemStep, qualRowRelevant, validateApplication, type AppData, type Problems } from "@/lib/applications/template";
import { FieldInput, type Lookups } from "./FormParts";
import { ApplicationReview } from "./ApplicationReview";
import { ApplicationDocuments } from "./ApplicationDocuments";
import { cn } from "@/lib/utils";

type Val = string | boolean | string[];

type Match = { id: string; lead_code: string; full_name: string; mobile: string | null; programme: string | null; application_id: string | null; reference_number: string | null; app_status: string | null };
type Created = { created: boolean; duplicate: boolean; hidden?: boolean; matches?: Match[]; lead_id?: string; application?: { id: string; data_version?: number } };
const digits10 = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(-10);

/** Collects only what a student record needs (name + mobile) the first time a NEW student's draft is saved. */
function IdentityDialog({ open, onClose, initial, admin, onConfirm, busy }: { open: boolean; onClose: () => void; initial: { full_name: string; mobile: string; email: string }; admin: boolean; busy: boolean; onConfirm: (v: { full_name: string; mobile: string; email: string; assign: string }) => void }) {
  const [v, setV] = useState({ ...initial, assign: "auto" }); const { data: dir } = useDirectory(); const { scope } = useScope();
  useEffect(() => { if (open) setV({ ...initial, assign: "auto" }); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const bad = { name: v.full_name.trim().length < 2, mobile: digits10(v.mobile).length !== 10 || !/^[6-9]/.test(digits10(v.mobile)), email: !!v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email) };
  const counsellors = (dir ?? []).filter((u) => u.role === "COUNSELLOR" && u.is_active !== false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()} title="Start saving this application" description="Add the student's name and mobile number. The student is registered in the CRM, with this application, when you continue." className="max-w-lg">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!bad.name && !bad.mobile && !bad.email) onConfirm(v); }}>
        <Field label="Student full name *"><Input autoFocus value={v.full_name} maxLength={120} onChange={(e) => setV({ ...v, full_name: e.target.value })} aria-invalid={bad.name && !!v.full_name || undefined} /></Field>
        <Field label="Mobile number *"><Input inputMode="tel" value={v.mobile} maxLength={16} placeholder="10-digit mobile" onChange={(e) => setV({ ...v, mobile: e.target.value })} aria-invalid={bad.mobile && !!v.mobile || undefined} /></Field>
        <Field label="Email (optional)"><Input type="email" value={v.email} maxLength={120} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
        {admin ? <Field label="Counsellor"><Select value={v.assign} onChange={(e) => setV({ ...v, assign: e.target.value })}><option value="auto">Assign automatically (distribution rules)</option><option value="none">Leave unassigned</option>{counsellors.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</Select></Field>
          : <p className="flex items-center gap-1.5 rounded-lg bg-slate-50 p-2.5 text-xs text-app-muted"><UserCheck className="h-3.5 w-3.5" />This student will be assigned to you.</p>}
        {admin && scope === "TEST" && <p className="text-xs"><Badge tone="orange">TEST</Badge> <span className="text-app-muted">The student is created as test data and is excluded from Production.</span></p>}
        <div className="flex justify-end gap-2 pt-1"><Button type="button" onClick={onClose} disabled={busy}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={bad.name || bad.mobile || bad.email}>Save and continue</Button></div>
      </form>
    </Dialog>
  );
}

/** The six-step online application. Mirrors the printed form's sections; drafts autosave; submitting is idempotent and validated again on the server.
 *  With appId = null (a NEW student) nothing exists yet: the student and application are created together by the first successful draft save. */
export function ApplicationWizard({ appId: initialId, initial, version, admin, role, onSubmitted }: { appId: string | null; initial: AppData; version: number; admin: boolean; role?: "ADMIN" | "COUNSELLOR"; onSubmitted?: () => void }) {
  const { toast } = useToast(); const inv = useInvalidateCrm(); const router = useRouter(); const { scope } = useScope(); const r = role ?? (admin ? "ADMIN" : "COUNSELLOR");
  const [data, setData] = useState<AppData>(initial);
  const [step, setStep] = useState(() => { if (typeof window === "undefined" || !initialId) return 1; const k = `app-step:${initialId}`; const v = Number(window.sessionStorage.getItem(k)); window.sessionStorage.removeItem(k); return v >= 1 && v <= 6 ? v : 1; });
  const [maxStep, setMaxStep] = useState(initialId ? 6 : 1); const pendingStep = useRef(1);
  const [errors, setErrors] = useState<Problems>({}); const [saving, setSaving] = useState(false); const [submitting, setSubmitting] = useState(false); const [savedAt, setSavedAt] = useState<Date | null>(null); const [offlineErr, setOfflineErr] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false); const [dup, setDup] = useState<Created | null>(null); const [creating, setCreating] = useState(false);
  const dirty = useRef<Set<string>>(new Set()); const ver = useRef(version); const dataRef = useRef(data); dataRef.current = data; const idRef = useRef<string | null>(initialId); const chain = useRef<Promise<unknown>>(Promise.resolve());
  const pct = completionPercent(data);

  const districts = useQuery({ queryKey: ["lookup-districts", String(data.state ?? "")], staleTime: 300_000, queryFn: async () => {
    let q = supabaseBrowser().from("leads").select("district").not("district", "is", null).limit(300); if (data.state) q = q.eq("state", String(data.state));
    const { data: rows } = await q; return [...new Set((rows ?? []).map((r: { district: string }) => r.district).filter(Boolean))].sort();
  } });
  const lookups: Lookups = useMemo(() => ({ programmes: PROGRAMMES.filter((p) => p !== "Not sure yet"), states: [...INDIAN_STATES], districts: districts.data ?? [] }), [districts.data]);

  const set = useCallback((name: string, v: Val) => {
    setData((d) => {
      const next: AppData = { ...d, [name]: v }; dirty.current.add(name);
      for (const f of FIELDS) if (f.when && !f.when(next) && next[f.name] !== undefined && next[f.name] !== "" && next[f.name] !== false) { next[f.name] = f.kind === "checkbox" ? false : ""; dirty.current.add(f.name); }   // hidden answers never travel into the PDF
      if (name === "whatsapp_same_as_mobile" && v === true) { next.whatsapp = ""; dirty.current.add("whatsapp"); }
      if (name === "highest_qualification") for (const r of QUAL_ROWS) if (!qualRowRelevant(next, r.key)) for (const c of ["board", "year", "score"]) { const k = `${r.key}_${c}`; if (next[k]) { next[k] = ""; dirty.current.add(k); } }
      return next;
    });
    setErrors((e) => { if (!e[name]) return e; const { [name]: _x, ...rest } = e; void _x; return rest; });
  }, []);

  /** Creates the student + application together (NEW student only). Returns the application id, or null when the user must act first (identity / duplicate). */
  const createNow = useCallback(async (who: { full_name: string; mobile: string; email: string; assign: string }): Promise<string | null> => {
    setCreating(true);
    try {
      const res = await api<Created>("/api/applications", "POST", {
        method: "ONLINE", student: { full_name: who.full_name.trim(), mobile: who.mobile, email: who.email.trim() || undefined, programme: String(dataRef.current.programme_applied ?? "") || undefined, is_synthetic: admin && scope === "TEST" },
        data: { ...dataRef.current, full_name: who.full_name.trim(), mobile: digits10(who.mobile), ...(who.email.trim() ? { email: who.email.trim() } : {}) },
        assign_to: admin && who.assign !== "auto" && who.assign !== "none" ? who.assign : undefined, auto: admin && who.assign === "auto",
      });
      if (res.duplicate) { setIdentityOpen(false); setDup(res); return null; }
      const id = res.application!.id; idRef.current = id; ver.current = (res.application!.data_version ?? 1) + 1; dirty.current.clear(); setIdentityOpen(false); inv();
      toast("success", "Draft saved — the student was added to the CRM"); try { window.sessionStorage.setItem(`app-step:${id}`, String(pendingStep.current)); } catch { /* private mode */ } router.replace(appHref(r, id)); return id;
    } catch (e) { toast("error", (e as Error).message); return null; } finally { setCreating(false); }
  }, [admin, scope, inv, toast, router, r]);

  const doSave = useCallback(async (quiet: boolean, interactive: boolean): Promise<boolean> => {
    if (!idRef.current) { if (interactive) setIdentityOpen(true); return false; }        // a NEW student exists only after the user confirms name + mobile; autosave never registers anyone
    const keys = [...dirty.current]; if (!keys.length) return true;
    setSaving(true);
    try {
      const patch: AppData = {}; for (const k of keys) patch[k] = dataRef.current[k] ?? "";
      let r1: { data_version: number };
      try { r1 = await api<{ data_version: number }>(`/api/applications/${idRef.current}/save`, "POST", { data: patch, expected_version: ver.current }); }
      catch (e) {
        if ((e as { code?: string }).code !== "version_conflict" && !/version_conflict|changed|conflict/i.test((e as Error).message)) throw e;
        const cur = await supabaseBrowser().from("applications").select("data_version").eq("id", idRef.current).maybeSingle();       // someone else saved: our keys still merge safely on top
        r1 = await api<{ data_version: number }>(`/api/applications/${idRef.current}/save`, "POST", { data: patch, expected_version: cur.data?.data_version });
      }
      keys.forEach((k) => dirty.current.delete(k)); ver.current = r1.data_version; setSavedAt(new Date()); setOfflineErr(false); if (!quiet) toast("success", "Draft saved"); return true;
    } catch (e) { setOfflineErr(true); toast("error", `Not saved: ${(e as Error).message}`); return false; } finally { setSaving(false); }
  }, [toast]);
  /** Saves are queued one after another, so “Save and continue” always waits for an autosave in flight instead of silently doing nothing. */
  const save = useCallback((quiet = true, interactive = false) => { const run = chain.current.then(() => doSave(quiet, interactive)); chain.current = run.catch(() => undefined); return run; }, [doSave]);
  const pickExisting = async (m: Match) => {
    setDup(null);
    if (m.application_id) { toast("info", `${m.reference_number ?? "An application"} already exists for ${m.full_name} — opening it. Details typed here were not applied.`); router.replace(appHref(r, m.application_id)); return; }
    setCreating(true);
    try {
      const c = await api<{ id: string }>("/api/applications", "POST", { lead_id: m.id, method: "ONLINE" });
      const patch: AppData = {}; for (const [k, v] of Object.entries(dataRef.current)) if (v !== "" && v !== false && !(Array.isArray(v) && !v.length) && !["full_name", "mobile", "email"].includes(k)) patch[k] = v;
      if (Object.keys(patch).length) await api(`/api/applications/${c.id}/save`, "POST", { data: patch }).catch(() => undefined);
      inv(); dirty.current.clear(); router.replace(appHref(r, c.id));
    } catch (e) { toast("error", (e as Error).message); } finally { setCreating(false); }
  };

  useEffect(() => { const t = setInterval(() => { if (dirty.current.size && idRef.current) void save(true); }, 4000); return () => clearInterval(t); }, [save]);
  useEffect(() => { const h = (e: BeforeUnloadEvent) => { if (dirty.current.size) { e.preventDefault(); e.returnValue = ""; } }; window.addEventListener("beforeunload", h); return () => window.removeEventListener("beforeunload", h); }, []);

  const downloadDraft = async () => {
    pendingStep.current = step; if (!idRef.current) { await save(true, true); return; }
    if (!(await save(true, true))) return; window.location.assign(`/api/applications/${idRef.current}/pdf`);
  };
  const go = (n: number) => { setStep(n); setMaxStep((m) => Math.max(m, n)); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const next = async () => {
    pendingStep.current = Math.min(6, step + 1);
    const p = validateApplication(data, step); setErrors(p);
    if (Object.keys(p).length) { toast("error", "Please complete the highlighted fields."); return; }
    if (await save(true, true)) go(Math.min(6, step + 1));
  };
  const reviewProblems = useMemo(() => (step === 6 ? validateApplication(data) : {}), [data, step]);
  const submit = async () => {
    const p = validateApplication(data); setErrors(p);
    if (Object.keys(p).length) { const s = firstProblemStep(p) ?? 1; toast("error", `${Object.keys(p).length} required field(s) need attention.`); go(s); return; }
    if (!(await save(true, true)) || !idRef.current) return;
    setSubmitting(true);
    try { const r = await api<{ reference_number: string; snapshot: boolean }>(`/api/applications/${idRef.current}/submit`, "POST", {}); inv(); toast("success", `Application ${r.reference_number} submitted`); onSubmitted?.(); router.refresh(); }
    catch (e) { toast("error", (e as Error).message); inv(); } finally { setSubmitting(false); }
  };

  const defs = FIELDS.filter((f) => f.step === step && (!f.when || f.when(data)));
  const sections = [...new Set(defs.map((d) => d.section))];
  const SECTION_TITLE: Record<string, string> = { "01": "Programme preference", "02": "Student personal details", "03": "Residential address", "04": "Parent / guardian details", "05": "Academic qualifications", "06": "Scholarship and student services", "07": "Source of enquiry", "08": "Document checklist", "09": "Applicant declaration" };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-app-border bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-bold">Application {pct}% complete</p>
          <p className="flex items-center gap-1.5 text-xs text-app-muted">{offlineErr ? <><CloudOff className="h-3.5 w-3.5 text-danger" />Not saved — retrying</> : saving ? "Saving…" : savedAt ? <><Check className="h-3.5 w-3.5 text-ok" />Draft saved {savedAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}</> : "Changes save automatically"}</p></div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Application completion"><div className="h-full rounded-full bg-brand-yellow transition-all" style={{ width: `${pct}%` }} /></div>
        <ol className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6">{STEPS.map((s) => (
          <li key={s.n}><button type="button" disabled={s.n > maxStep} onClick={() => go(s.n)} aria-current={s.n === step ? "step" : undefined}
            className={cn("w-full rounded-lg border px-2 py-1.5 text-left text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50", s.n === step ? "border-brand-yellow bg-brand-cream text-brand-charcoal" : "border-app-border bg-white text-app-muted hover:border-slate-300")}>
            <span className="block text-[10px] font-bold text-brand-accent">STEP {s.n}</span>{s.title}</button></li>))}</ol>
      </div>

      <div className="rounded-xl border border-app-border bg-white p-4 sm:p-5">
        <h2 className="text-base font-bold">{STEPS[step - 1].title}</h2><p className="mb-4 text-xs text-app-muted">{STEPS[step - 1].sub}. Fields marked <span className="text-danger">*</span> are required.</p>
        {step === 6 ? (
          <div className="space-y-4">
            <div className="rounded-lg bg-slate-50 p-3 text-xs text-app-muted">I declare that the information provided in this application is accurate and complete to the best of my knowledge. I understand that submission of this application does not guarantee admission and that admission is subject to the applicable eligibility criteria, verification requirements and university policies.</div>
            <div className="grid gap-3">{defs.map((f) => <FieldInput key={f.name} def={f} data={data} set={set} error={errors[f.name]} lookups={lookups} />)}</div>
            <p className="text-[11px] text-app-muted">Consents are optional and never pre-selected. The signature lines on the printed form are left for the student and guardian to sign by hand; this system never signs on anyone&apos;s behalf.</p>
            <h3 className="pt-2 text-sm font-bold">Review your application</h3>
            <ApplicationReview data={data} problems={reviewProblems} onEdit={go} />
          </div>
        ) : (
          <div className="space-y-6">
            {sections.map((sec) => (
              <fieldset key={sec} className="space-y-4"><legend className="mb-2 text-xs font-bold uppercase tracking-wide text-brand-charcoal">Section {sec} — {SECTION_TITLE[sec]}</legend>
                <div className="grid gap-4 sm:grid-cols-2">{defs.filter((d) => d.section === sec).map((f) => <FieldInput key={f.name} def={f} data={data} set={set} error={errors[f.name]} lookups={lookups} />)}</div>
                {step === 4 && sec === "05" && <QualTable data={data} set={set} errors={errors} />}
              </fieldset>
            ))}
            {step === 5 && <div className="space-y-2"><h3 className="text-xs font-bold uppercase tracking-wide text-brand-charcoal">Upload documents</h3><p className="text-xs text-app-muted">Optional now — documents can also be added after submission. The checklist above records what is enclosed; uploads below are stored privately.</p>{idRef.current ? <ApplicationDocuments appId={idRef.current} canUpload admin={admin} /> : <p className="rounded-lg bg-slate-50 p-3 text-xs text-app-muted">Save the draft first — documents are attached to the saved application.</p>}</div>}
          </div>
        )}
      </div>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-app-border bg-white/95 p-3 backdrop-blur">
        <Button onClick={() => go(Math.max(1, step - 1))} disabled={step === 1}><ArrowLeft className="h-4 w-4" />Previous</Button>
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => { pendingStep.current = step; void downloadDraft(); }} disabled={creating} title={idRef.current ? "Download the watermarked draft PDF" : "Save the draft first"}><Download className="h-4 w-4" />Download draft PDF</Button>
          <Button onClick={() => { pendingStep.current = step; void save(false, true); }} loading={saving}><Save className="h-4 w-4" />Save draft</Button>
          {step < 5 ? <Button variant="primary" onClick={next} loading={saving}>Save and continue<ArrowRight className="h-4 w-4" /></Button>
            : step === 5 ? <Button variant="primary" onClick={next} loading={saving}>Review application<ArrowRight className="h-4 w-4" /></Button>
            : <Button variant="primary" onClick={submit} loading={submitting} disabled={Object.keys(reviewProblems).length > 0}><Send className="h-4 w-4" />Submit application</Button>}
        </div>
      </div>
      <IdentityDialog open={identityOpen} onClose={() => setIdentityOpen(false)} busy={creating} admin={admin} initial={{ full_name: String(data.full_name ?? ""), mobile: String(data.mobile ?? ""), email: String(data.email ?? "") }}
        onConfirm={(v) => { setData((d) => ({ ...d, full_name: v.full_name.trim(), mobile: digits10(v.mobile), ...(v.email.trim() ? { email: v.email.trim() } : {}) })); void createNow(v); }} />
      <Dialog open={!!dup} onOpenChange={(o) => !o && setDup(null)} title={dup?.hidden ? "This student is already in the CRM" : "This student may already be in the CRM"} description={dup?.hidden ? "A student with these contact details exists but is not assigned to you." : "Nothing was created. Choose the existing student to avoid a duplicate."} className="max-w-lg">
        {dup?.hidden ? <div className="space-y-3 text-sm"><p className="text-app-muted">Ask an administrator to assign the student to you or to start the application for you. No new student or application was created.</p><div className="flex justify-end"><Button variant="primary" onClick={() => setDup(null)}>OK</Button></div></div> : (
          <ul className="divide-y divide-app-border rounded-lg border border-app-border">{(dup?.matches ?? []).map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-3 p-3"><div className="min-w-0"><p className="truncate text-sm font-semibold">{m.full_name}</p><p className="truncate text-xs text-app-muted"><span className="font-mono">{m.lead_code}</span> · {m.mobile ?? "no mobile"}{m.reference_number ? ` · ${m.reference_number}` : ""}</p></div>
              <Button size="sm" variant="primary" loading={creating} onClick={() => pickExisting(m)}>{m.application_id ? "Open application" : "Use this student"}</Button></li>))}</ul>)}
      </Dialog>
      {step === 6 && Object.keys(reviewProblems).length > 0 && <p className="text-center text-xs text-danger">{Object.keys(reviewProblems).length} required field(s) are missing — use “Edit” beside the section to complete them.</p>}
    </div>
  );
}

function QualTable({ data, set, errors }: { data: AppData; set: (n: string, v: Val) => void; errors: Problems }) {
  const rows = QUAL_ROWS.filter((r) => qualRowRelevant(data, r.key));
  if (!data.highest_qualification) return <p className="text-xs text-app-muted">Choose the highest qualification to see the relevant qualification rows.</p>;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-sm"><caption className="sr-only">Academic qualifications</caption>
      <thead><tr className="text-left text-[11px] uppercase tracking-wide text-app-muted"><th className="pb-1 pr-2">Qualification</th><th className="pb-1 pr-2">Board / University *</th><th className="pb-1 pr-2">Passing year *</th><th className="pb-1">Percentage / CGPA</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key} className="align-top"><th scope="row" className="py-1 pr-2 text-left text-xs font-semibold">{r.label}</th>
        {(["board", "year", "score"] as const).map((c) => { const k = `${r.key}_${c}`; return <td key={c} className="py-1 pr-2"><Input aria-label={`${r.label} ${c}`} inputMode={c === "board" ? undefined : "decimal"} maxLength={c === "year" ? 4 : 60} value={String(data[k] ?? "")} onChange={(e) => set(k, c === "year" ? e.target.value.replace(/\D/g, "") : e.target.value)} aria-invalid={!!errors[k] || undefined} className={errors[k] ? "border-danger" : undefined} />{errors[k] && <p role="alert" className="mt-0.5 text-[11px] text-danger">{errors[k]}</p>}</td>; })}</tr>)}</tbody></table></div>
  );
}
