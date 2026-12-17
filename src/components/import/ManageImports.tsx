"use client";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, FolderOpen, FlaskConical, Info, RotateCcw, Search, ShieldCheck, SlidersHorizontal, Trash2 } from "lucide-react";
import { Button, Field, Input, Select, Skeleton } from "@/components/ui/primitives";
import { Dialog, Sheet } from "@/components/ui/overlay";
import { FilterField, FilterGrid } from "@/components/ui/filters";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { fmtDateTimeY } from "@/lib/utils";

export const IMPORT_PHRASE = "DELETE IMPORTED LEADS";
export type ImportRow = { id: string; batch_code: string; file_name: string; created_at: string; uploaded_by: string | null; source_category: string; campaign_name: string | null; total_rows: number; created_count: number;
  repeat_count: number; review_count: number; invalid_rows: number; skipped_count: number; failed_count: number; status: string; is_test: boolean; classification: "TEST" | "PRODUCTION"; cleanup_status: "NONE" | "PARTIALLY_CLEANED" | "CLEANED_UP";
  cleaned_at: string | null; cleaned_by_name?: string | null; imported_leads?: number; deleted_leads?: number; deleted_repeats?: number; protected_leads?: number; manual_review_leads?: number; remaining_leads?: number; leads_now: number; assigned_now: number; unassigned_now: number; contacted_now: number; applications_now: number; confirmed_now: number };
type Reasoned = { batch_code: string; lead_code: string; reasons: string[] };
export type CleanupPreview = { batches: { id: string; batch_code: string; file_name: string; mode: string; total_rows: number; leads_now: number; eligible_leads: number; protected: number; manual_review: number; eligible_repeats: number; cleanup_status: string }[];
  totals: { records_originally_imported: number; leads_in_selected_batches: number; eligible_leads: number; eligible_repeat_enquiries: number; protected: number; manual_review: number; leads_remaining_after: number };
  will_delete: Record<string, number>; protected: Reasoned[]; manual_review: Reasoned[]; already_cleaned: boolean; preserved: string };

const STATUS: Record<string, string> = { COMPLETED: "Completed", COMPLETED_WITH_ERRORS: "Completed with errors", PROCESSING: "In progress", VALIDATED: "Ready to import", UPLOADED: "Not validated", FAILED: "Failed" };
const CLEANUP: Record<string, string> = { NONE: "Not cleaned", PARTIALLY_CLEANED: "Partially cleaned up", CLEANED_UP: "Cleaned up" };
const DEP: Record<string, string> = { enquiries: "Enquiries (original)", repeat_enquiries: "Repeat enquiries removed from existing students", assignments: "Assignments", call_logs: "Call logs", follow_ups: "Follow-ups", status_history: "Status history", notes: "Notes", applications: "Applications",
  notifications: "Notifications", duplicate_review: "Duplicate-review records", consent_records: "Consent records", whatsapp_messages: "WhatsApp messages" };
const Pill = ({ tone, children }: { tone: string; children: React.ReactNode }) => <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${tone}`}>{children}</span>;
const Metric = ({ label, value }: { label: string; value: number }) => <div className="rounded-lg bg-slate-50 px-2.5 py-1.5"><p className="text-[10px] font-semibold uppercase tracking-wide text-app-muted">{label}</p><p className="text-base font-extrabold tabular-nums">{value.toLocaleString("en-IN")}</p></div>;

/** "Manage Imports" button for the administrator dashboard + the drawer, preview and confirmation it opens. Render for administrators only (the server enforces it too). */
export function ManageImportsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className="border-brand-yellow text-brand-accent hover:bg-brand-cream" onClick={() => setOpen(true)} aria-haspopup="dialog"><FolderOpen className="h-4 w-4" aria-hidden />Manage Imports</Button>
      {open && <ManageImports open={open} onOpenChange={setOpen} />}
    </>
  );
}

export function ManageImports({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { toast } = useToast(); const qc = useQueryClient(); const inv = useInvalidateCrm();
  const list = useQuery({ queryKey: ["import-overview"], enabled: open, refetchInterval: open ? 15_000 : false, queryFn: () => api<ImportRow[]>("/api/admin/imports", "GET") });
  const [text, setText] = useState(""); const [cls, setCls] = useState(""); const [source, setSource] = useState(""); const [campaign, setCampaign] = useState(""); const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const nActive = [text, cls, source, campaign, from, to].filter(Boolean).length;
  const resetFilters = () => { setText(""); setCls(""); setSource(""); setCampaign(""); setFrom(""); setTo(""); };
  const [sel, setSel] = useState<string[]>([]); const [details, setDetails] = useState<string | null>(null); const [busyId, setBusyId] = useState<string | null>(null);
  const [pv, setPv] = useState<{ ids: string[]; data: CleanupPreview | null; error: string | null; loading: boolean } | null>(null); const [confirm, setConfirm] = useState(false); const [phrase, setPhrase] = useState(""); const [running, setRunning] = useState(false);

  const rows = useMemo(() => list.data ?? [], [list.data]);
  const sources = useMemo(() => Array.from(new Set(rows.map((r) => r.source_category))).sort(), [rows]);
  const campaigns = useMemo(() => Array.from(new Set(rows.map((r) => r.campaign_name).filter(Boolean) as string[])).sort(), [rows]);
  const shown = rows.filter((r) => (!text || `${r.file_name} ${r.batch_code}`.toLowerCase().includes(text.toLowerCase())) && (!cls || r.classification === cls) && (!source || r.source_category === source) && (!campaign || r.campaign_name === campaign)
    && (!from || r.created_at.slice(0, 10) >= from) && (!to || r.created_at.slice(0, 10) <= to));
  const refresh = () => { inv(); ["import-overview", "import-batches", "assignment-audit", "stats", "charts", "leads", "recent-status", "follow-ups", "nav-counts", "team", "sources", "campaigns", "lead", "recent-activity"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); };

  const loadPreview = async (ids: string[]) => {
    setConfirm(false); setPhrase(""); setPv({ ids, data: null, error: null, loading: true });
    try { setPv({ ids, data: await api<CleanupPreview>("/api/admin/imports/cleanup-preview", "POST", { batch_ids: ids }), error: null, loading: false }); }
    catch (e) { setPv({ ids, data: null, error: (e as Error).message, loading: false }); }
  };
  const toggleTest = async (r: ImportRow) => {
    setBusyId(r.id);
    try { const x = await api<{ leads: number }>("/api/admin/test-data/flag", "POST", { batch_id: r.id, is_test: !r.is_test }); toast("success", `${x.leads} lead(s) ${r.is_test ? "returned to production" : "marked as test data (kept, hidden from production figures)"}`); refresh(); }
    catch (e) { toast("error", (e as Error).message); } finally { setBusyId(null); }
  };
  const run = async () => {
    if (!pv?.data) return; setRunning(true);
    try {
      const t = pv.data.totals; const r = await api<{ leads_deleted: number; repeat_enquiries_removed: number; already_cleaned?: boolean }>("/api/admin/imports/cleanup", "POST", { batch_ids: pv.ids, phrase, expected_leads: t.eligible_leads, expected_repeats: t.eligible_repeat_enquiries });
      toast("success", r.already_cleaned ? "These imports were already cleaned up. Nothing changed." : `${r.leads_deleted} imported lead(s) and ${r.repeat_enquiries_removed} repeat enquiry record(s) deleted. Dashboards are refreshing.`);
      setConfirm(false); setPv(null); setSel([]); setPhrase(""); refresh();
    } catch (e) {
      const m = (e as Error).message; toast("error", m); setConfirm(false); setPhrase("");
      if (/changed since the preview/i.test(m)) await loadPreview(pv.ids); else setPv({ ...pv, error: m });             // stale preview → show a fresh one, never delete on old numbers
    } finally { setRunning(false); }
  };
  const t = pv?.data?.totals; const eligible = (t?.eligible_leads ?? 0) + (t?.eligible_repeat_enquiries ?? 0);

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange} title="Manage Imports" width="max-w-5xl">
        <div className="flex h-full flex-col">
          <div className="border-b border-app-border p-4 pr-12">
            <h2 className="flex items-center gap-2 text-lg font-bold"><FolderOpen className="h-5 w-5 text-brand-accent" aria-hidden />Manage Imports</h2>
            <p className="mt-1 flex items-start gap-1.5 text-xs text-app-muted"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span><b>Mark as test data</b> only <i>reclassifies</i> a batch: its leads are hidden from production dashboards, queues, counts and capacity but nothing is deleted. <b>Delete imported leads</b> <i>permanently removes</i> every eligible record the batch created (assignments, history, follow-ups, call logs and test applications included) — it works on production or test batches, and genuine admissions and real activity are always protected. The <b>import history</b> (file name, counts, who and when) always stays. The <b>uploaded file contents</b> are cleared automatically by the retention job and are not affected here.</span></p>
            <div role="search" aria-label="Search and filter imports" className="mt-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[12rem] flex-1"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-app-muted" aria-hidden /><Input aria-label="Search by file name or batch" className="pl-8" placeholder="Search file or batch" value={text} onChange={(e) => setText(e.target.value)} /></div>
                <Button className="sm:hidden" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} aria-controls="import-filters"><SlidersHorizontal className="h-4 w-4" aria-hidden />Filters{nActive ? ` (${nActive})` : ""}</Button>
                {nActive > 0 && <Button variant="ghost" onClick={resetFilters}><RotateCcw className="h-4 w-4" aria-hidden />Reset filters</Button>}
              </div>
              <FilterGrid id="import-filters" className={showFilters ? "" : "max-sm:hidden"}>
                <FilterField label="Data scope"><Select value={cls} onChange={(e) => setCls(e.target.value)}><option value="">Test + production</option><option value="PRODUCTION">Production only</option><option value="TEST">Test only</option></Select></FilterField>
                <FilterField label="Source"><Select value={source} onChange={(e) => setSource(e.target.value)}><option value="">All sources</option>{sources.map((s) => <option key={s}>{s}</option>)}</Select></FilterField>
                <FilterField label="Campaign"><Select value={campaign} onChange={(e) => setCampaign(e.target.value)}><option value="">All campaigns</option>{campaigns.map((s) => <option key={s}>{s}</option>)}</Select></FilterField>
                <FilterField label="Uploaded from"><Input type="date" className="min-w-0" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></FilterField>
                <FilterField label="Uploaded to"><Input type="date" className="min-w-0" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></FilterField>
              </FilterGrid>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-brand-yellow" checked={shown.length > 0 && shown.every((r) => sel.includes(r.id))} onChange={(e) => setSel(e.target.checked ? Array.from(new Set([...sel, ...shown.map((r) => r.id)])) : sel.filter((id) => !shown.some((r) => r.id === id)))} />Select all shown ({shown.length})</label>
              <Button variant="danger" disabled={!sel.length} onClick={() => loadPreview(sel)}><Trash2 className="h-4 w-4" aria-hidden />Delete imported leads{sel.length ? ` (${sel.length} selected)` : ""}</Button>
            </div>
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/60 p-4">
            {list.isLoading ? <Skeleton className="h-40" /> : list.error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-danger">{(list.error as Error).message}</p> : !shown.length ? <p className="py-10 text-center text-sm text-app-muted">{rows.length ? "No imports match these filters." : "No imports yet."}</p> : shown.map((r) => (
              <article key={r.id} className="rounded-xl border border-app-border bg-white p-3.5 shadow-card" aria-label={r.file_name}>
                <div className="flex flex-wrap items-start gap-3">
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-brand-yellow" aria-label={`Select ${r.file_name}`} checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-sm font-bold" title={r.file_name}>{r.file_name}</h3>
                      <Pill tone={r.classification === "TEST" ? "bg-brand-cream text-brand-accent" : "bg-slate-100 text-slate-700"}>{r.classification === "TEST" ? "TEST DATA" : "PRODUCTION"}</Pill>
                      <Pill tone="bg-blue-50 text-blue-700">{STATUS[r.status] ?? r.status}</Pill>
                      <Pill tone={r.cleanup_status === "NONE" ? "bg-slate-50 text-app-muted" : "bg-green-50 text-success"}>{CLEANUP[r.cleanup_status]}</Pill></div>
                    <p className="mt-0.5 text-xs text-app-muted">Batch <b>{r.batch_code}</b> · {fmtDateTimeY(r.created_at)} · by {r.uploaded_by ?? "—"} · {r.source_category}{r.campaign_name ? ` · ${r.campaign_name}` : ""}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" variant="ghost" onClick={() => setDetails(details === r.id ? null : r.id)} aria-expanded={details === r.id}>View details</Button>
                    <a className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-app-border bg-white px-2.5 text-xs font-semibold hover:bg-slate-50" href={`/api/import/batches/${r.id}/report?kind=report`}><Download className="h-3.5 w-3.5" aria-hidden />Import report</a>
                    {r.cleanup_status !== "CLEANED_UP" && <Button size="sm" loading={busyId === r.id} onClick={() => toggleTest(r)} title="Classification only — nothing is deleted"><FlaskConical className="h-3.5 w-3.5" aria-hidden />{r.is_test ? "Return to production" : "Mark as test data"}</Button>}
                    <Button size="sm" variant="danger" disabled={r.leads_now === 0 && r.cleanup_status === "CLEANED_UP"} onClick={() => loadPreview([r.id])}><Trash2 className="h-3.5 w-3.5" aria-hidden />Delete imported leads</Button>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-9">
                  <Metric label="Rows uploaded" value={r.total_rows} /><Metric label="Unique leads created" value={r.created_count} /><Metric label="Repeat enquiries" value={r.repeat_count} />
                  <Metric label="Assigned now" value={r.assigned_now} /><Metric label="Unassigned now" value={r.unassigned_now} /><Metric label="Contacted" value={r.contacted_now} />
                  <Metric label="Applications" value={r.applications_now} /><Metric label="Confirmed" value={r.confirmed_now} /><Metric label="Leads in CRM now" value={r.leads_now} />
                </div>
                {r.cleanup_status !== "NONE" && (
                  <p className="mt-2 rounded-lg bg-green-50 px-3 py-2 text-xs text-success" data-testid="cleanup-history">
                    <b>{CLEANUP[r.cleanup_status]}</b>{r.cleaned_at ? ` on ${fmtDateTimeY(r.cleaned_at)}` : ""}{r.cleaned_by_name ? ` by ${r.cleaned_by_name}` : ""} · imported {r.imported_leads ?? r.created_count} · permanently deleted <b>{r.deleted_leads ?? 0}</b> · protected {r.protected_leads ?? 0} · remaining <b>{r.remaining_leads ?? r.leads_now}</b>
                  </p>
                )}
                {details === r.id && (
                  <dl className="mt-3 grid gap-x-6 gap-y-1 rounded-lg border border-app-border bg-slate-50 p-3 text-xs sm:grid-cols-2">
                    {[["Import batch ID", r.id], ["Batch code", r.batch_code], ["File", r.file_name], ["Uploaded", fmtDateTimeY(r.created_at)], ["Uploaded by", r.uploaded_by ?? "—"], ["Lead source", r.source_category], ["Campaign", r.campaign_name ?? "—"],
                      ["Import status", STATUS[r.status] ?? r.status], ["Classification", r.classification === "TEST" ? "Test data" : "Production"], ["Cleanup", `${CLEANUP[r.cleanup_status]}${r.cleaned_at ? ` · ${fmtDateTimeY(r.cleaned_at)}` : ""}`],
                      ["Possible duplicates for review", String(r.review_count)], ["Invalid or skipped rows", String(r.invalid_rows + r.skipped_count)], ["Failed rows", String(r.failed_count)]].map(([k, v]) => <div key={k} className="flex justify-between gap-3 border-b border-app-border/60 py-0.5"><dt className="text-app-muted">{k}</dt><dd className="break-all text-right font-semibold">{v}</dd></div>)}
                  </dl>
                )}
              </article>
            ))}
          </div>
        </div>
      </Sheet>

      {/* Step 1: preview — nothing is deleted from here */}
      <Dialog open={!!pv && !confirm} onOpenChange={(o) => { if (!o) setPv(null); }} title="Review before deleting" description="This is a preview. Nothing has been deleted yet." className="max-w-3xl">
        {pv?.loading && <Skeleton className="h-40" />}
        {pv?.error && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-danger"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><span>{pv.error}</span></div>}
        {pv?.data && t && (
          <div className="space-y-3 text-sm">
            <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs font-semibold uppercase text-app-muted">Selected imports</p>
              <ul className="mt-1 space-y-0.5">{pv.data.batches.map((b) => <li key={b.id} className="flex flex-wrap justify-between gap-2"><span className="truncate font-semibold">{b.file_name} <span className="font-normal text-app-muted">({b.batch_code}{b.mode === "TEST" ? " · test data" : ""})</span></span><span className="text-xs text-app-muted">{b.eligible_leads} to delete · {b.protected} protected · {b.manual_review} to review</span></li>)}</ul></div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="Records originally imported" value={t.records_originally_imported} /><Metric label="Unique leads eligible for deletion" value={t.eligible_leads} /><Metric label="Repeat enquiries to remove" value={t.eligible_repeat_enquiries} /><Metric label="Records that will remain" value={t.leads_remaining_after} />
              <Metric label="Protected genuine records" value={t.protected} /><Metric label="Need manual review" value={t.manual_review} />
            </div>
            <div className="overflow-x-auto rounded-lg border border-app-border"><table className="w-full text-sm"><caption className="p-2 text-left font-semibold">Also removed with the eligible leads</caption><tbody>
              {Object.entries(pv.data.will_delete).filter(([k]) => k in DEP).map(([k, v]) => <tr key={k} className="border-t border-app-border"><td className="p-2">{DEP[k]}</td><td className="p-2 text-right font-semibold tabular-nums">{v}</td></tr>)}</tbody></table></div>
            {pv.data.protected.length > 0 && <details className="rounded-lg border border-amber-200 bg-amber-50 p-3"><summary className="cursor-pointer font-semibold text-warn">Protected — will NOT be deleted ({t.protected})</summary>
              <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs">{pv.data.protected.map((p) => <li key={p.lead_code}>{p.lead_code} ({p.batch_code}): {p.reasons.join("; ")}</li>)}</ul></details>}
            {pv.data.manual_review.length > 0 && <details className="rounded-lg border border-amber-200 bg-amber-50 p-3" open><summary className="cursor-pointer font-semibold text-warn">Needs manual review — will NOT be deleted ({t.manual_review})</summary>
              <ul className="mt-2 max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs">{pv.data.manual_review.map((p) => <li key={p.lead_code}>{p.lead_code} ({p.batch_code}): {p.reasons.join("; ")}</li>)}</ul></details>}
            <p className="flex items-start gap-2 text-xs text-app-muted"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />{pv.data.preserved}</p>
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs font-semibold text-danger"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Eligible deleted records cannot be recovered through the CRM.</p>
            <div className="flex justify-end gap-2"><Button onClick={() => setPv(null)}>Cancel</Button>
              {eligible > 0 ? <Button variant="danger" onClick={() => setConfirm(true)}><Trash2 className="h-4 w-4" aria-hidden />Continue to confirmation</Button> : <p className="self-center text-sm font-semibold text-success">{pv.data.already_cleaned ? "Already cleaned up." : "Nothing eligible to delete."}</p>}</div>
          </div>
        )}
      </Dialog>

      {/* Step 2: separate confirmation */}
      <Dialog open={confirm && !!pv?.data} onOpenChange={(o) => { if (!o) { setConfirm(false); setPhrase(""); } }} title="Confirm permanent deletion" className="max-w-md">
        {pv?.data && t && (
          <div className="space-y-3 text-sm">
            <p className="rounded-lg border border-red-200 bg-red-50 p-3 font-semibold text-danger">You are about to permanently delete {t.eligible_leads} eligible imported leads from {pv.ids.length} selected batch{pv.ids.length === 1 ? "" : "es"}.</p>
            {t.eligible_repeat_enquiries > 0 && <p className="text-xs text-app-muted">{t.eligible_repeat_enquiries} repeat enquiry record(s) added to existing students will also be removed; those students stay.</p>}
            <Field label={`Type ${IMPORT_PHRASE} to enable deletion`}><Input value={phrase} autoComplete="off" spellCheck={false} onChange={(e) => setPhrase(e.target.value)} placeholder={IMPORT_PHRASE} /></Field>
            <p className="text-xs text-app-muted">The server checks your administrator access and that these exact counts still apply. If anything changed since the preview, nothing is deleted and you will see a fresh preview.</p>
            <div className="flex justify-end gap-2"><Button onClick={() => { setConfirm(false); setPhrase(""); }}>Back</Button><Button variant="danger" disabled={phrase !== IMPORT_PHRASE} loading={running} onClick={run}><Trash2 className="h-4 w-4" aria-hidden />Permanently delete</Button></div>
          </div>
        )}
      </Dialog>
    </>
  );
}
