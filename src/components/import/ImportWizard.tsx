"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, Download, FileSpreadsheet, History, RefreshCw, Upload } from "lucide-react";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useDirectory } from "@/hooks/useData";
import { Button, Card, Field, Input, Select } from "@/components/ui/primitives";
import { Stat } from "@/components/dashboard/parts";
import { cn } from "@/lib/utils";
import { FIELDS, SOURCE_CATEGORIES, normaliseRow } from "@/lib/import/schema";

type UploadInfo = { batch_id: string; file_name: string; file_type: string; sheet_name: string | null; headers: string[]; total_rows: number; sample: { n: number; cells: string[] }[]; mapping: Record<string, string>; warnings: string[] };
type Batch = { id: string; batch_code: string; status: string; file_name: string; headers: string[]; mapping: Record<string, string>; total_rows: number; invalid_rows: number; existing_rows: number; review_rows: number; in_file_dup_rows: number;
  processed_rows: number; created_count: number; repeat_count: number; matched_leads: number; skipped_count: number; review_count: number; failed_count: number; assigned_count: number };
type RowInfo = { row_no: number; raw: string[] | null; status: string; errors: string[]; warnings: string[]; match_kind: string | null; in_file_dup_of: number | null; error: string | null };
const MAX_BYTES = 4 * 1024 * 1024;
const STEPS = ["Upload", "Map columns", "Validate & review", "Import & results"];

async function uploadFile(file: File, sheet?: string): Promise<{ needs_sheet: true; sheets: { name: string }[] } | ({ needs_sheet?: false } & UploadInfo)> {
  const fd = new FormData(); fd.append("file", file); if (sheet) fd.append("sheet", sheet);
  let res: Response;
  try { res = await fetch("/api/import/batches", { method: "POST", body: fd }); } catch { throw new Error("Network error — nothing was imported. Check your connection and upload again."); }
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) throw new Error(j?.message || `Upload failed (${res.status})`);
  return j.data;
}

export function ImportWizard() {
  const resume = useSearchParams().get("batch");
  const [step, setStep] = useState(1); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null); const [sheets, setSheets] = useState<string[] | null>(null); const [sheet, setSheet] = useState("");
  const [info, setInfo] = useState<UploadInfo | null>(null); const [batch, setBatch] = useState<Batch | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [source, setSource] = useState<string>("Bulk Import"); const [campaign, setCampaign] = useState(""); const [year, setYear] = useState(2027);
  const [dup, setDup] = useState<"MATCH" | "SKIP">("MATCH"); const [amode, setAmode] = useState<"NONE" | "SINGLE" | "AUTO" | "COLUMN">("NONE"); const [assignTo, setAssignTo] = useState("");
  const [consent, setConsent] = useState(false); const [isTest, setIsTest] = useState(false); const [override, setOverride] = useState(false); const [progress, setProgress] = useState<{ label: string; pct: number } | null>(null);
  const [filter, setFilter] = useState("ATTENTION"); const [rows, setRows] = useState<RowInfo[]>([]);
  const [running, setRunning] = useState(false); const [paused, setPaused] = useState(false);
  const { data: dir } = useDirectory(); const inv = useInvalidateCrm(); const dropRef = useRef<HTMLInputElement>(null);
  const counsellors = (dir ?? []).filter((d) => d.role === "COUNSELLOR" && d.is_active);

  const loadBatch = useCallback(async (id: string) => { const b = await api<Batch>(`/api/import/batches/${id}`, "GET"); setBatch(b); return b; }, []);
  const loadRows = useCallback(async (id: string, f: string) => { const r = await api<{ rows: RowInfo[] }>(`/api/import/batches/${id}/rows?filter=${f}&limit=50`, "GET"); setRows(r.rows); }, []);

  useEffect(() => { // resume an import started earlier (from Import History)
    if (!resume) return;
    loadBatch(resume).then((b) => {
      setInfo({ batch_id: b.id, file_name: b.file_name, file_type: "", sheet_name: null, headers: b.headers, total_rows: b.total_rows, sample: [], mapping: b.mapping, warnings: [] }); setMapping(b.mapping ?? {});
      setStep(b.status === "UPLOADED" ? 2 : b.status === "VALIDATED" ? 3 : 4);
    }).catch((e) => setErr((e as Error).message));
  }, [resume, loadBatch]);

  const pick = async (f: File, sh?: string) => {
    setErr(null); setBusy(true); setFile(f);
    if (!/\.(xlsx|csv)$/i.test(f.name)) { setBusy(false); return setErr("Only .xlsx and .csv files are accepted."); }
    if (f.size > MAX_BYTES) { setBusy(false); return setErr("The file is larger than 4 MB. Split it into parts of up to about 10,000 rows."); }
    try {
      const r = await uploadFile(f, sh);
      if (r.needs_sheet) { setSheets(r.sheets.map((s) => s.name)); setSheet(r.sheets[0]?.name ?? ""); return; }
      setSheets(null); setInfo(r); setMapping(r.mapping); setStep(2);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const mappedKeys = Object.values(mapping).filter(Boolean);
  const missing = ["full_name", "mobile"].filter((k) => !mappedKeys.includes(k)).map((k) => FIELDS.find((f) => f.key === k)!.label);
  const dupKeys = mappedKeys.filter((k, i) => mappedKeys.indexOf(k) !== i);
  const preview = info?.sample.slice(0, 15).map((r) => ({ n: r.n, ...normaliseRow(r.cells, mapping) })) ?? [];
  const canValidate = !missing.length && !dupKeys.length && consent && (amode !== "SINGLE" || assignTo) && (amode !== "COLUMN" || mappedKeys.includes("assignee"));

  const validate = async () => {
    if (!info) return; setErr(null); setBusy(true); setProgress({ label: "Saving settings…", pct: 5 });
    try {
      await api(`/api/import/batches/${info.batch_id}`, "PATCH", { mapping, source_category: source, campaign_name: campaign, admission_year: year, duplicate_mode: dup, assignment_mode: amode, assign_to: amode === "SINGLE" ? assignTo : null, consent_confirmed: consent, is_test: isTest, override_capacity: override && amode !== "AUTO" && amode !== "NONE" });
      let done = false, n = 0;
      while (!done) { const r = await api<{ done: boolean; validated: number }>(`/api/import/batches/${info.batch_id}/validate`, "POST", {}); n += r.validated; done = r.done; setProgress({ label: `Checking rows… ${n.toLocaleString("en-IN")} of ${info.total_rows.toLocaleString("en-IN")}`, pct: Math.min(95, 10 + (n / Math.max(1, info.total_rows)) * 85) }); }
      const b = await loadBatch(info.batch_id); await loadRows(info.batch_id, "ATTENTION"); setFilter("ATTENTION"); setStep(3);
      if (b.total_rows === b.invalid_rows) setErr("No row in this file is valid. Download the invalid rows, correct them and upload again.");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); setProgress(null); }
  };

  const run = useCallback(async (id: string) => {
    setErr(null); setRunning(true); setPaused(false); setStep(4);
    try {
      for (;;) {
        const r = await api<{ remaining: number }>(`/api/import/batches/${id}/process`, "POST", {});
        await loadBatch(id);
        if (r.remaining === 0) break;
      }
      inv();
    } catch (e) { setPaused(true); setErr(`${(e as Error).message} Rows already imported are safe — press Resume to continue where it stopped.`); }
    finally { setRunning(false); await loadBatch(id).catch(() => undefined); }
  }, [loadBatch, inv]);

  const retry = async (id: string) => { setErr(null); try { const r = await api<{ requeued: number }>(`/api/import/batches/${id}/retry`, "POST", {}); if (r.requeued === 0) return setErr("There are no failed rows that can be retried."); await run(id); } catch (e) { setErr((e as Error).message); } };

  const valid = batch ? batch.total_rows - batch.invalid_rows : 0;
  const pctDone = batch && valid > 0 ? Math.min(100, Math.round(((batch.processed_rows) / valid) * 100)) : 0;
  const finished = batch && ["COMPLETED", "COMPLETED_WITH_ERRORS"].includes(batch.status);

  return (
    <div className="space-y-4">
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Import steps">
        {STEPS.map((s, i) => <li key={s} aria-current={step === i + 1 ? "step" : undefined} className={cn("flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-semibold", step === i + 1 ? "border-transparent bg-brand-gradient text-white" : step > i + 1 ? "border-green-200 bg-green-50 text-success" : "border-app-border bg-white text-app-muted")}>
          <span className="grid h-6 w-6 place-items-center rounded-full bg-white/25 text-xs">{step > i + 1 ? "✓" : i + 1}</span>{s}</li>)}
      </ol>
      {err && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-danger"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{err}</span></div>}

      {step === 1 && (
        <Card className="space-y-4 p-4 sm:p-6">
          <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) void pick(f); }}
            className="grid place-items-center gap-2 rounded-2xl border-2 border-dashed border-brand-orange/40 bg-brand-ivory px-4 py-10 text-center">
            <Upload className="h-8 w-8 text-brand-orange" aria-hidden />
            <p className="font-bold">Drag and drop your Excel or CSV file here</p>
            <p className="text-sm text-app-muted">.xlsx or .csv (UTF-8) · up to 4 MB · up to 10,000 students per file</p>
            <input ref={dropRef} type="file" accept=".xlsx,.csv" aria-label="Choose a file to import" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }} />
            <Button variant="primary" loading={busy} onClick={() => dropRef.current?.click()}>Browse files</Button>
            {file && <p className="text-sm"><b>{file.name}</b> · {(file.size / 1024).toFixed(0)} KB</p>}
          </div>
          {sheets && (
            <div className="flex flex-wrap items-end gap-2 rounded-xl border border-app-border p-3">
              <Field label="This workbook has several worksheets — choose the one with your students"><Select value={sheet} onChange={(e) => setSheet(e.target.value)}>{sheets.map((s) => <option key={s}>{s}</option>)}</Select></Field>
              <Button variant="primary" loading={busy} onClick={() => file && pick(file, sheet)}>Use this worksheet</Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">Need a template?</span>
            <a className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 font-semibold hover:bg-slate-50" href="/api/import/template?format=xlsx"><FileSpreadsheet className="h-4 w-4" />Excel template</a>
            <a className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 font-semibold hover:bg-slate-50" href="/api/import/template?format=csv"><Download className="h-4 w-4" />CSV template</a>
            <Link href="/admin/import-history" className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 font-semibold text-brand-orange hover:underline"><History className="h-4 w-4" />Import history</Link>
          </div>
          <p className="text-xs text-app-muted">Required columns: Student Name and Mobile Number. Everything else is optional. Importing records leads only — it never sends a message, e-mail or call.</p>
        </Card>
      )}

      {step === 2 && info && (
        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">Map columns</h3><p className="text-sm text-app-muted"><b>{info.file_name}</b>{info.sheet_name ? ` · ${info.sheet_name}` : ""} · {info.total_rows.toLocaleString("en-IN")} rows</p></div>
            {info.warnings.map((w) => <p key={w} className="rounded-lg bg-amber-50 p-2 text-xs text-warn">{w}</p>)}
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {info.headers.map((h, i) => <Field key={i} label={`${h || `Column ${i + 1}`}`} hint={info.sample[0]?.cells[i] ? `e.g. ${info.sample[0].cells[i].slice(0, 30)}` : undefined}>
                <Select value={mapping[String(i)] ?? ""} onChange={(e) => setMapping({ ...mapping, [String(i)]: e.target.value })}>
                  <option value="">— Ignore this column —</option>{FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}{f.required ? " *" : ""}</option>)}
                </Select></Field>)}
            </div>
            {missing.length > 0 && <p className="text-sm text-danger">Map a column to: {missing.join(", ")}.</p>}
            {dupKeys.length > 0 && <p className="text-sm text-danger">Each CRM field can be used by one column only.</p>}
          </Card>
          {preview.length > 0 && <Card className="overflow-x-auto p-0"><table className="w-full text-xs"><caption className="p-3 text-left text-sm font-bold">Preview (first {preview.length} rows, as they will be imported)</caption>
            <thead className="bg-slate-50 text-left"><tr><th className="p-2">Row</th><th className="p-2">Student</th><th className="p-2">Mobile</th><th className="p-2">Course</th><th className="p-2">Status</th><th className="p-2">Problems</th></tr></thead>
            <tbody>{preview.map((p) => <tr key={p.n} className="border-t border-app-border"><td className="p-2">{p.n}</td><td className="p-2">{String(p.data.full_name ?? "—")}</td><td className="p-2">{String(p.data.mobile ?? "—")}</td><td className="p-2">{String(p.data.programme ?? "—")}</td><td className="p-2">{String(p.data.stage ?? "NEW_LEAD")}</td>
              <td className={cn("p-2", p.errors.length ? "text-danger" : "text-warn")}>{[...p.errors, ...p.warnings].join("; ") || "—"}</td></tr>)}</tbody></table></Card>}
          <Card className="space-y-4 p-4">
            <h3 className="font-bold">Source, duplicates and assignment</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Source category *"><Select value={source} onChange={(e) => setSource(e.target.value)}>{SOURCE_CATEGORIES.map((s) => <option key={s}>{s}</option>)}</Select></Field>
              <Field label="Campaign name" hint="e.g. Hyderabad Education Expo 2027"><Input value={campaign} maxLength={200} onChange={(e) => setCampaign(e.target.value)} /></Field>
              <Field label="Admission year"><Input type="number" min={2024} max={2100} value={year} onChange={(e) => setYear(Number(e.target.value) || 2027)} /></Field>
            </div>
            <fieldset className="space-y-1.5"><legend className="text-sm font-semibold">If a student already exists in the CRM</legend>
              {([["MATCH", "Match them and record a repeat enquiry (recommended). Their owner, status and history stay unchanged."], ["SKIP", "Skip them and list them in the report."]] as const).map(([v, l]) => <label key={v} className="flex items-start gap-2 text-sm"><input type="radio" name="dup" className="mt-1 accent-[#F58220]" checked={dup === v} onChange={() => setDup(v)} />{l}</label>)}
              <p className="text-xs text-app-muted">A shared mobile or e-mail with a different name (a parent&apos;s phone) is never merged: it is imported as a new lead and sent to Duplicate Review.</p></fieldset>
            <fieldset className="space-y-1.5"><legend className="text-sm font-semibold">Counsellor assignment for NEW leads</legend>
              {([["NONE", "Keep unassigned"], ["SINGLE", "Assign all new leads to one counsellor"], ["AUTO", "Distribute fairly among available counsellors (respects daily capacity; the rest stay unassigned)"], ["COLUMN", "Use the Assigned Counsellor column"]] as const).map(([v, l]) => <label key={v} className="flex items-start gap-2 text-sm"><input type="radio" name="am" className="mt-1 accent-[#F58220]" checked={amode === v} onChange={() => setAmode(v)} />{l}</label>)}
              {amode === "SINGLE" && <Select aria-label="Counsellor" value={assignTo} onChange={(e) => setAssignTo(e.target.value)} className="max-w-xs"><option value="">Choose a counsellor…</option>{counsellors.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</Select>}
              {(amode === "SINGLE" || amode === "COLUMN") && <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-xs"><input type="checkbox" className="mt-0.5 accent-[#F58220]" checked={override} onChange={(e) => setOverride(e.target.checked)} /><span>Ignore the counsellor&apos;s daily capacity. <b>Leave unticked</b> so leads beyond the remaining capacity stay unassigned instead of overloading the counsellor.</span></label>}
              {amode !== "NONE" && !override && <p className="text-xs text-app-muted">Assignment respects each counsellor&apos;s remaining daily capacity (and availability). Anything beyond it stays unassigned.</p>}
              <p className="text-xs text-app-muted">Existing leads are never reassigned by an import.</p></fieldset>
            <label className={cn("flex items-start gap-2 rounded-lg border p-2.5 text-sm", isTest ? "border-brand-orange bg-orange-50" : "border-app-border")}><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#F58220]" checked={isTest} onChange={(e) => setIsTest(e.target.checked)} />
              <span><b>This is a TEST import</b> (fictional students). Test leads are marked, left out of production admissions figures and can never be messaged. Genuine students already in the CRM are not touched by a test import.</span></label>
            <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#F58220]" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              <span>I am permitted to store these students&apos; details. I understand that importing sends nothing and that the file&apos;s Consent Status column decides who may later be contacted.</span></label>
            {progress && <div role="status" className="space-y-1"><p className="text-sm font-semibold">{progress.label}</p><div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-brand-gradient transition-all" style={{ width: `${progress.pct}%` }} /></div></div>}
            <div className="flex flex-wrap gap-2"><Button onClick={() => { setStep(1); setInfo(null); setFile(null); }}>Choose another file</Button><Button variant="primary" disabled={!canValidate} loading={busy} onClick={validate}>Validate file</Button></div>
          </Card>
        </div>
      )}

      {step === 3 && batch && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Total rows" value={batch.total_rows.toLocaleString("en-IN")} /><Stat label="Valid" value={valid.toLocaleString("en-IN")} tone="green" /><Stat label="Invalid" value={batch.invalid_rows.toLocaleString("en-IN")} tone={batch.invalid_rows ? "red" : undefined} />
            <Stat label="Already in CRM" value={batch.existing_rows.toLocaleString("en-IN")} /><Stat label="Repeated in file" value={batch.in_file_dup_rows.toLocaleString("en-IN")} /><Stat label="Needs duplicate review" value={batch.review_rows.toLocaleString("en-IN")} tone={batch.review_rows ? "orange" : undefined} />
          </div>
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2"><h3 className="mr-auto font-bold">Rows that need attention</h3>
              <Select aria-label="Filter rows" className="w-auto" value={filter} onChange={(e) => { setFilter(e.target.value); void loadRows(batch.id, e.target.value); }}>
                {[["ATTENTION", "All needing attention"], ["INVALID", "Invalid"], ["EXISTING", "Already in CRM"], ["DUPLICATE", "Repeated in file"], ["REVIEW", "Duplicate review"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
              {batch.invalid_rows > 0 && <a className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 text-sm font-semibold hover:bg-slate-50" href={`/api/import/batches/${batch.id}/report?kind=invalid`}><Download className="h-4 w-4" />Download invalid rows</a>}
            </div>
            {rows.length === 0 ? <p className="py-6 text-center text-sm text-app-muted">Nothing here.</p> : <div className="overflow-x-auto"><table className="w-full text-xs"><thead className="bg-slate-50 text-left"><tr><th className="p-2">Row</th><th className="p-2">Result</th><th className="p-2">Details</th></tr></thead>
              <tbody>{rows.map((r) => <tr key={r.row_no} className="border-t border-app-border align-top"><td className="p-2 font-semibold">{r.row_no}</td>
                <td className="p-2">{r.status === "INVALID" ? <span className="text-danger">Invalid — will be skipped</span> : r.match_kind === "EXISTING" ? "Existing student" : r.match_kind === "REVIEW" ? "Shared contact — duplicate review" : r.in_file_dup_of ? `Repeats row ${r.in_file_dup_of}` : "OK"}</td>
                <td className="p-2 text-app-muted">{[...(r.errors ?? []), ...(r.warnings ?? [])].join("; ") || (r.in_file_dup_of ? `Same contact as row ${r.in_file_dup_of}` : "—")}</td></tr>)}</tbody></table></div>}
            <p className="text-xs text-app-muted">Invalid rows are never silently dropped — they are skipped, listed in the report and downloadable for correction.</p>
          </Card>
          <div className="flex flex-wrap gap-2"><Button onClick={() => setStep(2)}>Back to mapping</Button>
            <Button variant="primary" disabled={valid === 0} onClick={() => run(batch.id)}>Import {valid.toLocaleString("en-IN")} valid row{valid === 1 ? "" : "s"}</Button></div>
        </div>
      )}

      {step === 4 && batch && (
        <div className="space-y-4">
          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">{finished ? (batch.failed_count ? "Import finished with some failures" : "Import complete") : running ? "Importing…" : paused ? "Import paused" : "Ready to import"}</h3><span className="text-xs font-semibold text-app-muted">{batch.batch_code}</span></div>
            <div className="h-3 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pctDone} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-brand-gradient transition-all" style={{ width: `${finished ? 100 : pctDone}%` }} /></div>
            <p className="text-sm text-app-muted">{batch.processed_rows.toLocaleString("en-IN")} of {valid.toLocaleString("en-IN")} valid rows processed. You can leave this page; resume from Import History at any time.</p>
            {!finished && !running && <Button variant="primary" onClick={() => run(batch.id)}><RefreshCw className="h-4 w-4" />{batch.processed_rows ? "Resume import" : "Start import"}</Button>}
          </Card>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Rows processed" value={batch.processed_rows.toLocaleString("en-IN")} /><Stat label="New unique leads" value={batch.created_count.toLocaleString("en-IN")} tone="green" />
            <Stat label="Existing students matched" value={batch.matched_leads.toLocaleString("en-IN")} /><Stat label="Repeat enquiries" value={batch.repeat_count.toLocaleString("en-IN")} />
            <Stat label="Invalid / skipped" value={(batch.invalid_rows + batch.skipped_count).toLocaleString("en-IN")} /><Stat label="Sent to duplicate review" value={batch.review_count.toLocaleString("en-IN")} tone={batch.review_count ? "orange" : undefined} />
            <Stat label="Assigned to counsellors" value={batch.assigned_count.toLocaleString("en-IN")} /><Stat label="Failed" value={batch.failed_count.toLocaleString("en-IN")} tone={batch.failed_count ? "red" : undefined} />
          </div>
          {finished && <Card className="flex flex-wrap items-center gap-2 p-4">
            <a className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 text-sm font-semibold hover:bg-slate-50" href={`/api/import/batches/${batch.id}/report?kind=report`}><Download className="h-4 w-4" />Processing report</a>
            {batch.invalid_rows > 0 && <a className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 text-sm font-semibold hover:bg-slate-50" href={`/api/import/batches/${batch.id}/report?kind=invalid`}><Download className="h-4 w-4" />Invalid rows</a>}
            {batch.failed_count > 0 && <><a className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 text-sm font-semibold hover:bg-slate-50" href={`/api/import/batches/${batch.id}/report?kind=failed`}><Download className="h-4 w-4" />Failed rows</a><Button onClick={() => retry(batch.id)}><RefreshCw className="h-4 w-4" />Retry failed rows only</Button></>}
            <span className="flex-1" /><Link href="/admin/leads" className="text-sm font-semibold text-brand-orange hover:underline">View All Leads</Link>
            <Button variant="primary" onClick={() => { setStep(1); setInfo(null); setBatch(null); setFile(null); setConsent(false); setErr(null); }}><CheckCircle2 className="h-4 w-4" />Import another file</Button>
          </Card>}
        </div>
      )}
    </div>
  );
}
