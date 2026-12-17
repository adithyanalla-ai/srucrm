"use client";
import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory, nameOf, useRpc } from "@/hooks/useData";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge, StageBadge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { Dialog } from "@/components/ui/overlay";
import { useTeam } from "@/components/leads/Dialogs";
import { LeadsTable } from "@/components/leads/LeadsTable";
import { QueryBoundary, Section, useRange } from "@/components/dashboard/parts";
import { duration, fmtDateTimeY, formatPhone, num, pct, relativeTime, targetUtilisation } from "@/lib/utils";
import { useScope, withScope } from "@/hooks/useScope";

/* ───────── Duplicate review ───────── */
export function DuplicatesView() {
  const inv = useInvalidateCrm(); const { toast } = useToast();
  const q = useQuery({ queryKey: ["leads", "duplicates"], queryFn: async () => unwrap(await supabaseBrowser().from("duplicate_candidates").select("*, a:leads!duplicate_candidates_lead_id_fkey(id, full_name, mobile, email, programme, state, acquisition_source, created_at, stage), b:leads!duplicate_candidates_matched_lead_id_fkey(id, full_name, mobile, email, programme, state, acquisition_source, created_at, stage)").eq("status", "OPEN").order("created_at", { ascending: false }).limit(100)) as any[] });
  const act = async (id: string, action: "MERGE" | "DISMISS") => { try { await api(`/api/duplicates/${id}`, "POST", { action }); inv(); q.refetch(); toast("success", action === "MERGE" ? "Leads merged — history from both is kept" : "Marked as different students"); } catch (e) { toast("error", (e as Error).message); } };
  const P = ({ l, t }: { l: any; t: string }) => <div className="min-w-0 rounded-lg bg-slate-50 p-3"><p className="text-[10px] font-bold uppercase text-app-muted">{t}</p><Link href={`/admin/leads/${l.id}`} className="font-semibold hover:text-brand-accent">{l.full_name}</Link><p className="text-xs">{formatPhone(l.mobile)} · {l.email ?? "no email"}</p><p className="text-xs text-app-muted">{l.programme ?? "—"} · {l.state ?? "—"} · {l.acquisition_source} · {relativeTime(l.created_at)}</p><StageBadge stage={l.stage} /></div>;
  return (
    <div className="space-y-4">
      <PageHeader title="Duplicate Review" description="Different students sharing a parent's phone or email are never merged automatically. Review each pair: merge only if it's the same student." />
      {q.isLoading ? <Skeleton className="h-40" /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : !q.data?.length ? <EmptyState title="No duplicates to review" description="Matches that need a human decision appear here." /> : q.data.map((d) => (
        <Card key={d.id} className="space-y-3 p-4"><div className="flex items-center gap-2"><Badge tone="warn">{d.reason.replace(/_/g, " ").toLowerCase()}</Badge>{d.score != null && <span className="text-xs text-app-muted">name similarity {Math.round(d.score * 100)}%</span>}</div>
          <div className="grid gap-3 md:grid-cols-2"><P l={d.a} t="This lead" /><P l={d.b} t="Matches" /></div>
          <div className="flex justify-end gap-2"><Button onClick={() => act(d.id, "DISMISS")}>Different students</Button><Button variant="primary" onClick={() => act(d.id, "MERGE")}>Same student — merge</Button></div></Card>))}
    </div>
  );
}

/* ───────── Assignment page ───────── */
export function AssignmentsView({ unassignedOnly }: { unassignedOnly?: boolean }) {
  const team = useTeam(); const inv = useInvalidateCrm(); const { toast } = useToast(); const { scope } = useScope();
  const auto = useQuery({ queryKey: ["settings", "auto"], queryFn: async () => (unwrap(await supabaseBrowser().from("app_settings").select("value").eq("key", "auto_assignment").maybeSingle()) as any)?.value?.enabled === true });
  const toggle = async () => { try { await api("/api/settings", "POST", { key: "auto_assignment", value: { enabled: !auto.data } }); auto.refetch(); toast("success", `Automatic assignment ${!auto.data ? "on" : "off"}`); } catch (e) { toast("error", (e as Error).message); } };
  type Pv = { eligible_leads: number; lead_ids: string[]; truncated: boolean; available_counsellors: number; reason: string | null;
    counsellors: { id: string; full_name: string; daily_target: number; assigned_today: number; expected_new: number }[]; excluded: { closed_or_invalid: number; other_scope: number; unavailable_counsellors: number } };
  const [pv, setPv] = useState<Pv | null>(null); const [busy, setBusy] = useState(false); const [progress, setProgress] = useState(0);
  const openPreview = async () => {
    try { setBusy(true); setPv(await api<Pv>("/api/admin/distribute/preview", "POST", { scope: scope === "ALL" ? "PRODUCTION" : scope })); }
    catch (e) { toast("error", (e as Error).message); } finally { setBusy(false); }
  };
  const distribute = async () => {
    if (!pv) return; setBusy(true); setProgress(0);
    try {
      const cs = pv.counsellors.map((c) => c.id); let offset = 0, done = 0;
      for (let k = 0; k < pv.lead_ids.length; k += 200) {
        const r = await api<{ assigned: number; next_offset: number }>("/api/admin/distribute/chunk", "POST", { lead_ids: pv.lead_ids.slice(k, k + 200), counsellor_ids: cs, offset });
        offset = r.next_offset; done += r.assigned; setProgress(k + 200);
      }
      inv(); setPv(null); toast("success", `${done} leads distributed equally`);
    } catch (e) { toast("error", (e as Error).message); inv(); } finally { setBusy(false); }
  };
  return (
    <div className="space-y-4">
      <PageHeader title={unassignedOnly ? "Unassigned Leads" : "Lead Assignment"} description="Assign leads manually, in bulk, or by even distribution. Unavailable or deactivated counsellors never receive leads." actions={<div className="flex gap-2"><Button onClick={toggle} aria-pressed={!!auto.data}>Auto-assign: {auto.data ? "On" : "Off"}</Button><Button variant="primary" loading={busy && !pv} onClick={openPreview}>Distribute all unassigned evenly</Button></div>} />
      <Dialog open={!!pv} onOpenChange={(o) => !o && !busy && setPv(null)} title="Distribute all unassigned leads equally" description="Daily targets are used for performance monitoring only. They do not restrict lead assignment." className="max-w-lg">
        {pv && <div className="space-y-3 text-sm">
          {pv.reason ? <p className="rounded-lg bg-amber-50 p-3 text-warn">{pv.reason}.</p> : <>
            <p><b>{pv.eligible_leads}</b> eligible open unassigned lead{pv.eligible_leads === 1 ? "" : "s"} will be distributed equally among <b>{pv.available_counsellors}</b> active and available counsellor{pv.available_counsellors === 1 ? "" : "s"}. Leads that already have an owner are not touched.</p>
            <ul className="divide-y divide-app-border rounded-lg border border-app-border">{pv.counsellors.map((c) => <li key={c.id} className="flex items-center justify-between gap-3 px-3 py-2"><span className="font-semibold">{c.full_name}</span><span className="text-xs text-app-muted">assigned today {c.assigned_today} · daily target {c.daily_target}</span><span className="font-bold">+{c.expected_new}</span></li>)}</ul>
            {pv.truncated && <p className="text-xs text-app-muted">Only the first {pv.lead_ids.length} are distributed now; run it again for the rest.</p>}</>}
          {(pv.excluded.closed_or_invalid > 0 || pv.excluded.other_scope > 0 || pv.excluded.unavailable_counsellors > 0) && <div className="rounded-lg bg-slate-50 p-3 text-xs text-app-muted"><p className="font-semibold text-brand-charcoal">Not included</p><ul className="list-disc pl-5">{pv.excluded.closed_or_invalid > 0 && <li>{pv.excluded.closed_or_invalid} closed, invalid or not-interested leads (no work to assign)</li>}{pv.excluded.other_scope > 0 && <li>{pv.excluded.other_scope} leads of the other data scope (test vs production)</li>}{pv.excluded.unavailable_counsellors > 0 && <li>{pv.excluded.unavailable_counsellors} counsellor{pv.excluded.unavailable_counsellors === 1 ? "" : "s"} unavailable or deactivated</li>}</ul></div>}
          {busy && <p className="text-xs text-app-muted">Distributing… {Math.min(progress, pv.lead_ids.length)} / {pv.lead_ids.length}</p>}
          <div className="flex justify-end gap-2"><Button disabled={busy} onClick={() => setPv(null)}>Cancel</Button><Button variant="primary" loading={busy} disabled={!!pv.reason} onClick={distribute}>Distribute {pv.eligible_leads} leads</Button></div></div>}
      </Dialog>
      <Card className="overflow-x-auto p-0"><table className="w-full min-w-[40rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase text-app-muted"><tr>{["Counsellor", "Status", "Assigned Today / Daily Target", "Total", "Uncontacted", "Overdue"].map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{(team.data ?? []).map((t) => <tr key={t.id}><td className="px-3 py-2 font-semibold">{t.full_name}</td><td className="px-3">{!t.is_active ? <Badge tone="neutral">Deactivated</Badge> : t.is_available ? <Badge tone="ok">Available</Badge> : <Badge tone="warn">Unavailable</Badge>}</td><td className="px-3"><span title="Assignments today / daily lead target (informational — it never limits assignment)">{t.assigned_today_production ?? t.assigned_today}/{t.daily_capacity}</span>{targetUtilisation(t.assigned_today_production ?? t.assigned_today, t.daily_capacity) !== null && <span className="ml-1.5 text-[11px] text-app-muted">({targetUtilisation(t.assigned_today_production ?? t.assigned_today, t.daily_capacity)}%)</span>}{(t.assigned_today_test ?? 0) > 0 && <span className="ml-1.5 rounded bg-brand-cream px-1.5 py-0.5 text-[10px] font-semibold text-[#B45309]" title="Test assignments are counted separately from production">+{t.assigned_today_test} test</span>}</td><td className="px-3">{t.total_assigned}</td><td className="px-3">{t.uncontacted}</td><td className={`px-3 ${t.overdue ? "font-semibold text-danger" : ""}`}>{t.overdue}</td></tr>)}</tbody></table></Card>
      <LeadsTable role="ADMIN" fixed={{ counsellor: "unassigned" }} />
    </div>
  );
}

/* ───────── Counsellors ───────── */
export function CounsellorsView() {
  const team = useTeam(); const inv = useInvalidateCrm(); const { toast } = useToast(); const [create, setCreate] = useState(false); const { dir } = { dir: useDirectory() }; void dir;
  const patch = async (id: string, body: object, ok: string) => { try { await api(`/api/admin/counsellors/${id}`, "PATCH", body); team.refetch(); inv(); toast("success", ok); } catch (e) { toast("error", (e as Error).message); } };
  return (
    <div className="space-y-4">
      <PageHeader title="Counsellors" description="Accounts are created by administrators only — public registration is disabled." actions={<Button variant="primary" onClick={() => setCreate(true)}>Add counsellor</Button>} />
      <QueryBoundary q={team}>{!team.data?.length ? <EmptyState title="No counsellors yet" description="Add the first counsellor to start assigning leads." /> : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{team.data.map((t) => (
        <Card key={t.id} className="space-y-3 p-4"><div className="flex items-start justify-between"><div><p className="font-bold">{t.full_name}</p><p className="text-xs text-app-muted">{t.email}{t.phone ? ` · ${formatPhone(t.phone)}` : ""}</p></div>{!t.is_active ? <Badge tone="neutral">Deactivated</Badge> : t.is_available ? <Badge tone="ok">Available</Badge> : <Badge tone="warn">Unavailable</Badge>}</div>
          <dl className="grid grid-cols-4 gap-2 text-center text-xs"><div><dd className="text-base font-bold">{t.total_assigned}</dd><dt className="text-app-muted">Leads</dt></div><div><dd className="text-base font-bold">{t.interested}</dd><dt className="text-app-muted">Interested</dt></div><div><dd className="text-base font-bold">{t.applications}</dd><dt className="text-app-muted">Applied</dt></div><div><dd className="text-base font-bold text-success">{t.confirmed}</dd><dt className="text-app-muted">Admitted</dt></div></dl>
          <p className="text-xs text-app-muted" data-testid="target-utilisation">Assigned today {t.assigned_today_production ?? t.assigned_today} · target utilisation {targetUtilisation(t.assigned_today_production ?? t.assigned_today, t.daily_capacity) ?? "—"}{targetUtilisation(t.assigned_today_production ?? t.assigned_today, t.daily_capacity) !== null ? "%" : ""} <span className="text-[11px]">(informational — never a limit)</span></p>
          <div className="flex items-center gap-2 text-xs"><label className="flex items-center gap-1.5">Daily lead target<Input aria-label={`Daily lead target for ${t.full_name}`} type="number" min={0} max={1000} className="h-8 w-20" defaultValue={t.daily_capacity} onBlur={(e) => Number(e.target.value) !== t.daily_capacity && patch(t.id, { daily_capacity: Number(e.target.value) }, "Daily lead target updated")} /></label></div>
          <div className="flex flex-wrap gap-2"><Button size="sm" disabled={!t.is_active} onClick={() => patch(t.id, { is_available: !t.is_available }, t.is_available ? "Marked unavailable" : "Marked available")}>{t.is_available ? "Mark unavailable" : "Mark available"}</Button><Button size="sm" variant={t.is_active ? "danger" : "primary"} onClick={() => confirm(t.is_active ? `Deactivate ${t.full_name}? They will be signed out of access immediately. Their leads stay assigned until you reassign them.` : `Reactivate ${t.full_name}?`) && patch(t.id, { is_active: !t.is_active }, t.is_active ? "Counsellor deactivated" : "Counsellor reactivated")}>{t.is_active ? "Deactivate" : "Reactivate"}</Button></div></Card>))}</div>}</QueryBoundary>
      <CreateCounsellor open={create} onOpenChange={setCreate} onDone={() => team.refetch()} />
    </div>
  );
}
function CreateCounsellor({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const { register, handleSubmit, watch, reset } = useForm({ defaultValues: { full_name: "", email: "", phone: "", daily_capacity: 50, mode: "invite", password: "" } }); const { toast } = useToast(); const [busy, setBusy] = useState(false); const mode = watch("mode");
  const submit = handleSubmit(async (v) => { setBusy(true); try { await api("/api/admin/counsellors", "POST", { ...v, daily_capacity: Number(v.daily_capacity), password: v.mode === "password" ? v.password : undefined, phone: v.phone || undefined }); toast("success", v.mode === "invite" ? "Invitation email sent" : "Counsellor created"); reset(); onOpenChange(false); onDone(); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(false); } });
  return <Dialog open={open} onOpenChange={onOpenChange} title="Add counsellor"><form onSubmit={submit} className="space-y-3"><Field label="Full name"><Input {...register("full_name", { required: true })} /></Field><Field label="Email"><Input type="email" {...register("email", { required: true })} /></Field><Field label="Mobile (optional)"><Input {...register("phone")} /></Field><Field label="Daily lead target"><Input type="number" min={0} {...register("daily_capacity")} /></Field><Field label="Access"><Select {...register("mode")}><option value="invite">Send an invitation email (recommended)</option><option value="password">Set a temporary password</option></Select></Field>{mode === "password" && <Field label="Temporary password" hint="At least 10 characters, with letters and numbers. Share it securely; the counsellor should change it."><Input type="password" autoComplete="new-password" {...register("password")} /></Field>}<div className="flex justify-end gap-2"><Button type="button" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={busy}>Create</Button></div></form></Dialog>;
}

/* ───────── Team performance ───────── */
export function TeamPerformanceView() {
  const r = useRange("30d"); const q = useRpc<any[]>(["team", "performance", r.args], "crm_team_performance", r.args);
  const cols: [string, (t: any) => React.ReactNode][] = [["Assigned", (t) => t.leads_assigned], ["Attempted", (t) => t.leads_attempted], ["Contacted", (t) => t.leads_contacted], ["Attempts", (t) => t.contact_attempts], ["Connected", (t) => t.successful_connections], ["Connect rate", (t) => pct(t.successful_connections, t.contact_attempts)], ["Avg first response", (t) => t.avg_first_response_seconds != null ? duration(t.avg_first_response_seconds) : "—"], ["Follow-ups done", (t) => t.followups_completed], ["Overdue", (t) => <span className={t.overdue_followups ? "font-semibold text-danger" : ""}>{t.overdue_followups}</span>], ["Interested", (t) => t.interested_students], ["Qualified", (t) => t.qualified_students], ["Applications", (t) => t.applications], ["Admissions", (t) => <b className="text-success">{t.confirmed_admissions}</b>]];
  return (
    <div className="space-y-4"><PageHeader title="Team Performance" description={`${r.label}. Admissions are credited to the counsellor who owned the lead when an administrator verified it.`} actions={r.ui} />
      <QueryBoundary q={q}>{!q.data?.length ? <EmptyState title="No counsellors yet" /> : <Card className="overflow-x-auto p-0"><table className="w-full min-w-[60rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase text-app-muted"><tr><th className="px-3 py-2.5 font-semibold">Counsellor</th>{cols.map(([h]) => <th key={h} className="px-3 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{q.data.map((t) => <tr key={t.id}><td className="px-3 py-2 font-semibold">{t.full_name}{!t.is_active && <span className="ml-1 text-xs text-app-muted">(inactive)</span>}</td>{cols.map(([h, f]) => <td key={h} className="px-3 tabular-nums">{f(t)}</td>)}</tr>)}</tbody></table></Card>}</QueryBoundary></div>
  );
}

/* ───────── Applications / admissions ───────── */
export function ApplicationsView({ confirmed }: { confirmed?: boolean }) {
  const { data: dir } = useDirectory(); const { scope } = useScope();
  const q = useQuery({ queryKey: [confirmed ? "admissions" : "applications", "list", scope], queryFn: async () => confirmed
    ? unwrap(await withScope(supabaseBrowser().from("admissions").select(`*, leads${scope === "ALL" ? "" : "!inner"}(id, full_name, programme, mobile, state, is_synthetic)`), scope, "leads.is_synthetic").eq("status", "VERIFIED").order("verified_at", { ascending: false }).limit(500)) as any[]
    : unwrap(await withScope(supabaseBrowser().from("applications").select(`*, leads${scope === "ALL" ? "" : "!inner"}(id, full_name, programme, mobile, stage, assigned_to, is_synthetic)`), scope, "leads.is_synthetic").not("started_at", "is", null).order("updated_at", { ascending: false }).limit(500)) as any[] });
  return (
    <div className="space-y-4"><PageHeader title={confirmed ? "Confirmed Admissions" : "Applications"} description={confirmed ? "Verified by an administrator." : "Application, document, eligibility and fee verification status."} />
      <QueryBoundary q={q}>{!q.data?.length ? <EmptyState title={confirmed ? "No confirmed admissions yet" : "No applications yet"} /> : <Card className="overflow-x-auto p-0"><table className="w-full min-w-[48rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase text-app-muted"><tr>{(confirmed ? ["Student", "Programme", "Credited to", "Verified", "Notes"] : ["Student", "Programme", "Stage", "Submitted", "Documents", "Eligibility", "Fee"]).map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{q.data.map((a) => confirmed
        ? <tr key={a.id}><td className="px-3 py-2"><Link className="font-semibold hover:text-brand-accent" href={`/admin/leads/${a.lead_id}`}>{a.leads?.full_name}</Link></td><td className="px-3">{a.leads?.programme ?? "—"}</td><td className="px-3">{nameOf(dir, a.credited_counsellor_id) ?? "—"}</td><td className="px-3 text-xs">{fmtDateTimeY(a.verified_at)} by {nameOf(dir, a.verified_by)}</td><td className="max-w-xs truncate px-3 text-xs text-app-muted">{a.notes}</td></tr>
        : <tr key={a.id}><td className="px-3 py-2"><Link className="font-semibold hover:text-brand-accent" href={`/admin/leads/${a.lead_id}`}>{a.leads?.full_name}</Link></td><td className="px-3">{a.leads?.programme ?? "—"}</td><td className="px-3">{a.leads && <StageBadge stage={a.leads.stage} />}</td><td className="px-3 text-xs">{a.submitted_at ? fmtDateTimeY(a.submitted_at) : "Not submitted"}</td>{[a.document_status, a.eligibility_status, a.fee_status].map((s, i) => <td key={i} className="px-3"><Badge tone={s === "VERIFIED" ? "ok" : s === "REJECTED" ? "danger" : s === "PENDING" ? "warn" : "neutral"}>{String(s).replace("_", " ").toLowerCase()}</Badge></td>)}</tr>)}</tbody></table></Card>}</QueryBoundary></div>
  );
}
void Section; void num; void Select;
