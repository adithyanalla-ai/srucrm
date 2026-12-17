"use client";
import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, FlaskConical, ShieldCheck, Trash2 } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Button, Card, Field, Input, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { fmtDateTimeY } from "@/lib/utils";

type Batch = { id: string; batch_code: string; file_name: string; created_at: string; created_count: number; is_test: boolean; test_cleaned_at: string | null };
type Preview = { batch: Batch & { campaign_name: string | null; source_category: string }; leads_in_batch: number; eligible_leads: number; not_test_like: number;
  needs_manual_review: { lead_code: string; reasons: string[] }[]; will_delete: Record<string, number>; preserved: string };
const LABELS: Record<string, string> = { leads: "Leads", enquiries: "Enquiries", assignments: "Lead assignments", call_logs: "Call logs", follow_ups: "Follow-ups", status_history: "Status history", activities: "Timeline activities", notes: "Notes",
  applications: "Application records", admissions_unverified: "Unverified admission records", notifications: "Notifications", duplicate_review: "Duplicate-review records", consent_records: "Consent records", whatsapp_conversations: "WhatsApp conversations", whatsapp_messages: "WhatsApp messages" };
export const PHRASE = "DELETE TEST DATA";

export function DataManagementView() {
  const { toast } = useToast(); const qc = useQueryClient(); const inv = useInvalidateCrm();
  const [batchId, setBatchId] = useState(""); const [preview, setPreview] = useState<Preview | null>(null); const [phrase, setPhrase] = useState(""); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const batches = useQuery({ queryKey: ["import-batches", "data-mgmt"], queryFn: async () => unwrap(await supabaseBrowser().from("import_batches").select("id, batch_code, file_name, created_at, created_count, is_test, test_cleaned_at").order("created_at", { ascending: false }).limit(50)) as Batch[] });
  const audit = useQuery({ queryKey: ["assignment-audit"], queryFn: () => api<any>("/api/admin/test-data/audit", "GET") });
  const refreshAll = () => { inv(); ["import-batches", "assignment-audit", "leads", "stats", "charts"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); };

  const load = async (id: string) => { setBatchId(id); setPreview(null); setPhrase(""); setErr(null); if (!id) return; setBusy(true); try { setPreview(await api<Preview>(`/api/admin/test-data/preview?batch=${id}`, "GET")); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const flag = async (isTest: boolean) => { setBusy(true); try { const r = await api<{ leads: number }>("/api/admin/test-data/flag", "POST", { batch_id: batchId, is_test: isTest }); toast("success", `${r.leads} lead(s) ${isTest ? "marked as test data" : "returned to production"}.`); refreshAll(); await load(batchId); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(false); } };
  const run = async () => {
    if (!preview) return; setBusy(true); setErr(null);
    try { const r = await api<{ leads_deleted: number }>("/api/admin/test-data/execute", "POST", { batch_id: batchId, phrase, expected_leads: preview.eligible_leads }); toast("success", `${r.leads_deleted} test lead(s) and their dependent records were deleted.`); refreshAll(); setPhrase(""); await load(batchId); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const a = audit.data;
  const compat = useQuery({ queryKey: ["db-compat"], queryFn: () => api<{ ok: boolean; required_migration: string; missing: { kind: string; name: string; problem: string; migration?: string; expected_arguments?: string }[] }>("/api/admin/db-compat", "GET"), staleTime: 60_000 });
  return (
    <div className="space-y-4">
      <PageHeader title="Data Management" description="Administrators only. Remove fictional test leads safely, mark a batch as test data, and audit lead assignment." actions={<Link href="/admin/settings" className="text-sm font-semibold text-brand-accent hover:underline">← Settings</Link>} />
      <Card className={`space-y-2 p-4 ${compat.data && !compat.data.ok ? "border-danger" : ""}`}>
        <h3 className="font-bold">Database compatibility</h3>
        {compat.isLoading ? <Skeleton className="h-10" /> : compat.error ? <p className="text-sm text-danger" role="alert">The compatibility check could not run.</p> : compat.data?.ok ? <p className="text-sm text-success">All database functions, arguments, columns and permissions required by this version are present.</p> : <div role="alert" className="text-sm"><p className="font-semibold text-danger">A required database update has not been applied. Run <code>supabase/migrations/{Array.from(new Set(compat.data?.missing.map((m) => m.migration ?? compat.data?.required_migration))).sort().join(", ")}</code> in the Supabase SQL Editor, then reload this page.</p><ul className="mt-2 list-disc pl-5 text-app-muted">{compat.data?.missing.map((m, i) => <li key={i}><code>{m.name}</code> — {m.problem}</li>)}</ul></div>}
      </Card>
      <Card className="space-y-4 p-4">
        <h3 className="flex items-center gap-2 font-bold"><FlaskConical className="h-4 w-4 text-brand-accent" />Test data cleanup</h3>
        <p className="text-sm text-app-muted">Pick the import batch that contains your fictional students. A lead is only eligible when it came from that batch <b>and</b> its name starts with TEST <b>and</b> it carries a “TEST DATA — DO NOT CONTACT” remark <b>and</b> its e-mail is empty or on example.com/.org/.net. A name alone is never enough. Leads with a verified admission, a genuine enquiry or an inbound WhatsApp message are excluded and listed for manual review.</p>
        <Field label="Import batch"><Select value={batchId} onChange={(e) => load(e.target.value)}><option value="">Choose a batch…</option>
          {(batches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.batch_code} · {b.file_name} · {b.created_count} new · {fmtDateTimeY(b.created_at)}{b.test_cleaned_at ? " · cleaned up" : b.is_test ? " · test" : ""}</option>)}</Select></Field>
        {batches.isLoading && <Skeleton className="h-10" />}
        {err && <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-danger"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{err}</span></div>}
        {preview && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3 text-sm">
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-app-muted">Batch</p><p className="font-semibold">{preview.batch.batch_code}</p><p className="text-xs">{preview.batch.campaign_name || preview.batch.source_category}</p></div>
              <div className="rounded-lg bg-slate-50 p-3"><p className="text-xs text-app-muted">Leads created by this batch</p><p className="text-xl font-extrabold">{preview.leads_in_batch}</p></div>
              <div className="rounded-lg bg-brand-cream p-3"><p className="text-xs text-app-muted">Matching fictional test leads</p><p className="text-xl font-extrabold text-brand-accent">{preview.eligible_leads}</p></div>
            </div>
            <div className="overflow-x-auto rounded-lg border border-app-border"><table className="w-full text-sm"><caption className="p-2 text-left font-semibold">Records that will be deleted</caption><tbody>
              {Object.entries(preview.will_delete).map(([k, v]) => <tr key={k} className="border-t border-app-border"><td className="p-2">{LABELS[k] ?? k}</td><td className="p-2 text-right font-semibold tabular-nums">{v}</td></tr>)}</tbody></table></div>
            {preview.not_test_like > 0 && <p className="rounded-lg bg-slate-50 p-2.5 text-sm">{preview.not_test_like} lead(s) from this batch do not carry every test marker and will <b>not</b> be touched.</p>}
            {preview.needs_manual_review.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><p className="font-semibold text-warn">Excluded — review manually ({preview.needs_manual_review.length})</p>
              <ul className="mt-1 list-disc pl-5">{preview.needs_manual_review.slice(0, 20).map((m) => <li key={m.lead_code}>{m.lead_code}: {m.reasons.join(", ")}</li>)}</ul></div>}
            <p className="flex items-start gap-2 text-xs text-app-muted"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" />{preview.preserved} The batch stays in Import History, marked “test data cleaned up”.</p>
            <div className="flex flex-wrap gap-2">
              {!preview.batch.is_test && <Button disabled={busy} onClick={() => flag(true)}>Mark batch as test data (keep leads)</Button>}
              {preview.batch.is_test && !preview.batch.test_cleaned_at && <Button disabled={busy} onClick={() => flag(false)}>Return batch to production</Button>}
            </div>
            {preview.eligible_leads > 0 ? (
              <div className="space-y-2 rounded-lg border border-red-200 bg-red-50/50 p-3">
                <Field label={`Type ${PHRASE} to enable deletion`}><Input value={phrase} autoComplete="off" onChange={(e) => setPhrase(e.target.value)} placeholder={PHRASE} /></Field>
                <Button variant="danger" disabled={phrase !== PHRASE} loading={busy} onClick={run}><Trash2 className="h-4 w-4" />Permanently delete {preview.eligible_leads} test lead{preview.eligible_leads === 1 ? "" : "s"}</Button>
                <p className="text-xs text-app-muted">This cannot be undone. It runs as one transaction: either everything listed is deleted, or nothing is.</p>
              </div>
            ) : <p className="text-sm font-semibold text-success">Nothing to delete for this batch.</p>}
          </div>
        )}
      </Card>
      <Card className="space-y-3 p-4">
        <h3 className="font-bold">Assignment audit</h3>
        {audit.isLoading ? <Skeleton className="h-24" /> : a && <>
          <p className="text-sm text-app-muted">{a.totals.leads} leads: {a.totals.assigned} assigned, {a.totals.unassigned_open} unassigned and open, {a.totals.unassigned_closed} unassigned and closed · {a.totals.production_leads} production, {a.totals.test_leads} test.</p>
          <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-sm"><thead className="bg-slate-50 text-left text-xs uppercase text-app-muted"><tr><th className="p-2">Counsellor</th><th className="p-2">Available</th><th className="p-2">Daily lead target</th><th className="p-2">Assigned today</th><th className="p-2">Target utilisation</th><th className="p-2">Owns now</th></tr></thead>
            <tbody>{a.counsellors.map((c: any) => <tr key={c.id} className="border-t border-app-border"><td className="p-2 font-semibold">{c.full_name}</td><td className="p-2">{c.is_active && c.is_available ? "Yes" : "No"}</td><td className="p-2">{c.daily_capacity}</td><td className="p-2">{c.assigned_today}</td><td className="p-2">{c.daily_capacity > 0 ? `${Math.round((c.assigned_today / c.daily_capacity) * 1000) / 10}%` : "—"}</td><td className="p-2">{c.currently_owns}</td></tr>)}</tbody></table></div>
          {a.days_over_capacity.length > 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><p className="font-semibold text-warn">Days when a counsellor received more leads than their daily target (informational — targets do not limit assignment)</p>
            <ul className="mt-1 list-disc pl-5">{a.days_over_capacity.map((d: any, i: number) => <li key={i}>{d.day}: {d.counsellor} received {d.assigned} (target {d.daily_capacity}) via {d.methods.join(", ")}</li>)}</ul></div>}
          <details className="text-sm"><summary className="cursor-pointer font-semibold text-brand-accent">Recent imports: assignment mode</summary>
            <ul className="mt-1 space-y-0.5 text-xs">{a.imports.map((i: any) => <li key={i.batch_code}>{i.batch_code}: {i.assignment_mode} · {i.new_leads} new · {i.assigned} assigned{i.is_test ? " · test" : ""}{i.test_cleaned_at ? " · cleaned up" : ""}</li>)}</ul></details>
        </>}
      </Card>
    </div>
  );
}
