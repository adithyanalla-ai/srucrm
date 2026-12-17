"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, CloudOff, Save, Send } from "lucide-react";
import { Button, Input } from "@/components/ui/primitives";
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

/** The six-step online application. Mirrors the printed form's sections; drafts autosave; submitting is idempotent and validated again on the server. */
export function ApplicationWizard({ appId, initial, version, admin, onSubmitted }: { appId: string; initial: AppData; version: number; admin: boolean; onSubmitted?: () => void }) {
  const { toast } = useToast(); const inv = useInvalidateCrm(); const router = useRouter();
  const [data, setData] = useState<AppData>(initial); const [step, setStep] = useState(1); const [maxStep, setMaxStep] = useState(1);
  const [errors, setErrors] = useState<Problems>({}); const [saving, setSaving] = useState(false); const [submitting, setSubmitting] = useState(false); const [savedAt, setSavedAt] = useState<Date | null>(null); const [offlineErr, setOfflineErr] = useState(false);
  const dirty = useRef<Set<string>>(new Set()); const ver = useRef(version); const dataRef = useRef(data); dataRef.current = data; const inflight = useRef(false);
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

  const save = useCallback(async (quiet = true): Promise<boolean> => {
    if (inflight.current) return false; const keys = [...dirty.current]; if (!keys.length) return true;
    inflight.current = true; setSaving(true);
    try {
      const patch: AppData = {}; for (const k of keys) patch[k] = dataRef.current[k] ?? "";
      const r = await api<{ data_version: number }>(`/api/applications/${appId}/save`, "POST", { data: patch, expected_version: ver.current });
      keys.forEach((k) => dirty.current.delete(k)); ver.current = r.data_version; setSavedAt(new Date()); setOfflineErr(false); if (!quiet) toast("success", "Draft saved"); return true;
    } catch (e) { setOfflineErr(true); toast("error", (e as Error).message); return false; } finally { inflight.current = false; setSaving(false); }
  }, [appId, toast]);

  useEffect(() => { const t = setInterval(() => { if (dirty.current.size) void save(true); }, 4000); return () => clearInterval(t); }, [save]);
  useEffect(() => { const h = (e: BeforeUnloadEvent) => { if (dirty.current.size) { e.preventDefault(); e.returnValue = ""; } }; window.addEventListener("beforeunload", h); return () => window.removeEventListener("beforeunload", h); }, []);

  const go = (n: number) => { setStep(n); setMaxStep((m) => Math.max(m, n)); window.scrollTo({ top: 0, behavior: "smooth" }); };
  const next = async () => {
    const p = validateApplication(data, step); setErrors(p);
    if (Object.keys(p).length) { toast("error", "Please complete the highlighted fields."); return; }
    if (await save(true)) go(Math.min(6, step + 1));
  };
  const reviewProblems = useMemo(() => (step === 6 ? validateApplication(data) : {}), [data, step]);
  const submit = async () => {
    const p = validateApplication(data); setErrors(p);
    if (Object.keys(p).length) { const s = firstProblemStep(p) ?? 1; toast("error", `${Object.keys(p).length} required field(s) need attention.`); go(s); return; }
    if (!(await save(true))) return;
    setSubmitting(true);
    try { const r = await api<{ reference_number: string; snapshot: boolean }>(`/api/applications/${appId}/submit`, "POST", {}); inv(); toast("success", `Application ${r.reference_number} submitted`); onSubmitted?.(); router.refresh(); }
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
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Application completion"><div className="h-full rounded-full bg-brand-gradient transition-all" style={{ width: `${pct}%` }} /></div>
        <ol className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6">{STEPS.map((s) => (
          <li key={s.n}><button type="button" disabled={s.n > maxStep} onClick={() => go(s.n)} aria-current={s.n === step ? "step" : undefined}
            className={cn("w-full rounded-lg border px-2 py-1.5 text-left text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50", s.n === step ? "border-brand-orange bg-orange-50 text-brand-charcoal" : "border-app-border bg-white text-app-muted hover:border-slate-300")}>
            <span className="block text-[10px] font-bold text-brand-orange">STEP {s.n}</span>{s.title}</button></li>))}</ol>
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
              <fieldset key={sec} className="space-y-4"><legend className="mb-2 text-xs font-bold uppercase tracking-wide text-brand-red">Section {sec} — {SECTION_TITLE[sec]}</legend>
                <div className="grid gap-4 sm:grid-cols-2">{defs.filter((d) => d.section === sec).map((f) => <FieldInput key={f.name} def={f} data={data} set={set} error={errors[f.name]} lookups={lookups} />)}</div>
                {step === 4 && sec === "05" && <QualTable data={data} set={set} errors={errors} />}
              </fieldset>
            ))}
            {step === 5 && <div className="space-y-2"><h3 className="text-xs font-bold uppercase tracking-wide text-brand-red">Upload documents</h3><p className="text-xs text-app-muted">Optional now — documents can also be added after submission. The checklist above records what is enclosed; uploads below are stored privately.</p><ApplicationDocuments appId={appId} canUpload admin={admin} /></div>}
          </div>
        )}
      </div>

      <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-app-border bg-white/95 p-3 backdrop-blur">
        <Button onClick={() => go(Math.max(1, step - 1))} disabled={step === 1}><ArrowLeft className="h-4 w-4" />Previous</Button>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => save(false)} loading={saving}><Save className="h-4 w-4" />Save draft</Button>
          {step < 6 ? <Button variant="primary" onClick={next} loading={saving}>Save and continue<ArrowRight className="h-4 w-4" /></Button>
            : <Button variant="primary" onClick={submit} loading={submitting} disabled={Object.keys(reviewProblems).length > 0}><Send className="h-4 w-4" />Submit application</Button>}
        </div>
      </div>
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
