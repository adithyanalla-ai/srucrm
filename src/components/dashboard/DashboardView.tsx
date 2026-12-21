"use client";
import { ActionLink } from "@/components/ui/ActionLink";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory, nameOf, useRpc } from "@/hooks/useData";
import { ManageImportsButton } from "@/components/import/ManageImports";
import { PageHeader, EmptyState } from "@/components/ui/primitives";
import { SourceBadge } from "@/components/ui/badges";
import { SocialDashboard } from "@/components/social/SocialDashboard";
import { BarList, FunnelViz, QueryBoundary, Section, SourceDonut, Stat, StatGrid, TrendChart, scopeFlag, useCharts, useRange, useStats } from "./parts";
import { fmtDateTime, num, pct, relativeTime } from "@/lib/utils";
import type { Lead } from "@/lib/types";
import { FOLLOW_UP_TYPE_MAP, STAGE_MAP } from "@/lib/constants";

const base = (a: boolean) => (a ? "/admin" : "/counsellor");
export function DashboardView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const r = useRange("30d"); const stats = useStats(r.args); const charts = useCharts(r.args); const { data: dir } = useDirectory();
  const L = `${base(admin)}/leads`; const s = stats.data ?? {};
  const flag = scopeFlag(r.scope); // PRODUCTION → false, TEST → true, ALL → no filter: the lists must follow the same scope as the KPIs
  const recent = useQuery({ queryKey: ["leads", "recent", r.scope], queryFn: async () => { let q = supabaseBrowser().from("leads").select("id, full_name, programme, state, stage, acquisition_source, acquisition_platform, assigned_to, created_at, is_synthetic").is("deleted_at", null); if (flag !== null) q = q.eq("is_synthetic", flag); return unwrap(await q.order("created_at", { ascending: false }).limit(8)) as Partial<Lead>[]; } });
  const due = useQuery({ queryKey: ["follow-ups", "due-soon", r.scope], queryFn: async () => { let q = supabaseBrowser().from("follow_ups").select("id, type, scheduled_at, lead_id, leads!inner(full_name, is_synthetic)").eq("status", "PENDING"); if (flag !== null) q = q.eq("leads.is_synthetic", flag); return unwrap(await q.order("scheduled_at").limit(8)) as any[]; } });
  const changes = useQuery({ queryKey: ["recent-status", r.scope], queryFn: async () => { let q = supabaseBrowser().from("lead_status_history").select("id, lead_id, new_stage, previous_stage, changed_by, created_at, leads!inner(full_name, is_synthetic)"); if (flag !== null) q = q.eq("leads.is_synthetic", flag); return unwrap(await q.order("created_at", { ascending: false }).limit(8)) as any[]; } });
  const team = useRpc<any[]>(["team", "performance", r.args], "crm_team_performance", r.args, admin);
  return (
    <div className="space-y-5">
      <PageHeader title={admin ? "Admissions Dashboard" : "My Dashboard"} description={`Admissions 2027 · ${r.label}${admin ? "" : " · your assigned leads"}`} actions={<>{admin && <ManageImportsButton />}{r.ui}</>} />
      {r.scope !== "PRODUCTION" && <div role="status" className="rounded-lg border border-brand-yellow bg-brand-cream p-2.5 text-sm text-brand-charcoal">{r.scope === "TEST" ? "Showing TEST leads only. These are fictional records, excluded from production admissions figures." : "Showing production AND test leads together. Switch back to “Production leads” for real admissions figures."}</div>}
      <SocialDashboard args={r.args} admin={admin} />
      <QueryBoundary q={stats} h="h-28">
        <h3 className="text-xs font-bold uppercase tracking-wide text-app-muted">Right now <span className="font-normal normal-case">· where {admin ? "the" : "your"} leads stand today (leads created in the selected period)</span></h3>
        <StatGrid>
          <Stat label={admin ? "Total unique leads" : "My leads"} value={num(s.total_unique)} sub={admin ? `${num(s.total_enquiries)} enquiries (counted) · ${num(s.repeat_enquiries ?? s.duplicate_enquiries)} repeat` : undefined} href={L} />
          <Stat label="New today" value={num(s.new_today)} sub="created since midnight IST" href={`${L}?view=new-today`} tone="orange" />
          <Stat label="Open leads" value={num(s.current_open)} sub={`${num(s.current_closed)} closed`} href={L} />
          {admin && <Stat label="Currently assigned" value={num(s.current_assigned)} sub={`of ${num(s.total_unique)} · has an owner now`} href={`${L}?milestone=assigned`} />}
          {admin && <Stat label="Unassigned — open" value={num(s.current_unassigned_open)} sub={`+ ${num(s.current_unassigned_closed)} closed with no owner`} href="/admin/leads/unassigned" tone={s.current_unassigned_open ? "red" : undefined} />}
          <Stat label="In “New Lead” stage now" value={num(s.current_new_stage)} sub="not yet worked on" href={`${L}?view=not-contacted`} tone={s.current_new_stage ? "orange" : undefined} />
          <Stat label="Interested now" value={num(s.current_interested)} sub="stage is Interested today" href={`${L}?milestone=interested`} />
          <Stat label="Qualified now" value={num(s.current_qualified)} sub="stage is Qualified today" href={`${L}?milestone=qualified`} />
          <Stat label="Follow-ups due today" value={num(s.followups_today)} href={`${base(admin)}/follow-ups`} tone="orange" />
          <Stat label="Overdue follow-ups" value={num(s.overdue)} href={`${base(admin)}/follow-ups`} tone={s.overdue ? "red" : undefined} />
          {admin && <Stat label="Assignment events" value={num(s.assignment_events)} sub="leads given an owner in this period" href={`${L}?milestone=assigned`} />}
          {admin && <Stat label="Needs review" value={num(s.pending_duplicates ?? s.needs_review)} sub="possible duplicate pairs awaiting a decision" href="/admin/leads/duplicates" tone={(s.pending_duplicates ?? s.needs_review) ? "orange" : undefined} />}
        </StatGrid>
        <h3 className="mt-4 text-xs font-bold uppercase tracking-wide text-app-muted">Funnel <span className="font-normal normal-case">· cumulative: students who have EVER reached each step, so these never go down</span></h3>
        <StatGrid>
          <Stat label="Ever contacted" value={num(s.contacted)} sub={pct(s.contacted, s.total_unique)} href={`${L}?milestone=contacted`} />
          <Stat label="Ever interested" value={num(s.interested)} sub={pct(s.interested, s.total_unique)} href={`${L}?milestone=interested`} />
          <Stat label="Ever qualified" value={num(s.qualified)} sub={pct(s.qualified, s.total_unique)} href={`${L}?milestone=qualified`} />
          <Stat label="Applications" value={num(s.applications)} sub={`${num(s.all_applications)} all-time`} href={`${L}?milestone=applications`} />
          <Stat label="Confirmed admissions" value={num(s.confirmed)} sub={`${pct(s.confirmed, s.total_unique)} of leads`} href={`${L}?milestone=confirmed`} tone="green" />
          <Stat label="Closed" value={num(s.closed)} sub="Not interested / eligible / invalid" href={`${L}?milestone=closed`} />
        </StatGrid>
      </QueryBoundary>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="xl:col-span-2"><Section title="New leads over time" subtitle="Unique students created each day (IST)"><QueryBoundary q={charts} h="h-60"><TrendChart data={charts.data?.trend ?? []} /></QueryBoundary></Section></div>
        <Section title="Leads by source" subtitle="Original acquisition source"><QueryBoundary q={charts} h="h-60"><SourceDonut data={charts.data?.by_source ?? []} /></QueryBoundary></Section>
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Section title="Conversion funnel" subtitle="Students who have ever reached each stage"><QueryBoundary q={charts}><FunnelViz data={charts.data?.funnel ?? []} /></QueryBoundary></Section>
        <Section title="Programmes"><QueryBoundary q={charts}><BarList data={charts.data?.courses ?? []} /></QueryBoundary></Section>
        <Section title="States"><QueryBoundary q={charts}><BarList data={charts.data?.states ?? []} color="#171717" /></QueryBoundary></Section>
      </div>
      {admin && <Section title="Counsellor performance" subtitle={r.label} action={<ActionLink href="/admin/team-performance" className="text-xs font-semibold text-brand-accent">Full report →</ActionLink>}>
        <QueryBoundary q={team}>{!team.data?.length ? <EmptyState title="No counsellors yet" description="Create counsellor accounts on the Counsellors page." /> : <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-sm"><thead className="text-left text-[11px] uppercase text-app-muted"><tr>{["Counsellor", "Assigned", "Attempted", "Connected", "Interested", "Qualified", "Applications", "Admissions", "Overdue"].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{team.data.map((t: any) => <tr key={t.id}><td className="px-2 py-2 font-semibold">{t.full_name}</td><td className="px-2">{t.leads_assigned}</td><td className="px-2">{t.leads_attempted}</td><td className="px-2">{t.successful_connections}</td><td className="px-2">{t.interested_students}</td><td className="px-2">{t.qualified_students}</td><td className="px-2">{t.applications}</td><td className="px-2 font-semibold text-success">{t.confirmed_admissions}</td><td className={`px-2 ${t.overdue_followups ? "font-semibold text-danger" : ""}`}>{t.overdue_followups}</td></tr>)}</tbody></table></div>}</QueryBoundary></Section>}
      <div className="grid gap-4 xl:grid-cols-3">
        <Section title="Recent leads" action={<ActionLink href={L} className="text-xs font-semibold text-brand-accent">View all →</ActionLink>}>
          <QueryBoundary q={recent}>{!recent.data?.length ? <p className="py-6 text-center text-sm text-app-muted">No leads yet.</p> : <ul className="divide-y divide-app-border">{recent.data.map((l) => <li key={l.id}><ActionLink href={`${L}/${l.id}`} className="flex items-center justify-between gap-2 py-2 hover:text-brand-accent"><span className="min-w-0"><span className="block truncate text-sm font-semibold">{l.full_name}</span><span className="block truncate text-xs text-app-muted">{l.programme ?? "—"} · {relativeTime(l.created_at)}</span></span><SourceBadge source={l.acquisition_source!} platform={l.acquisition_platform} /></ActionLink></li>)}</ul>}</QueryBoundary>
        </Section>
        <Section title="Next follow-ups" action={<ActionLink href={`${base(admin)}/follow-ups`} className="text-xs font-semibold text-brand-accent">All →</ActionLink>}>
          <QueryBoundary q={due}>{!due.data?.length ? <p className="py-6 text-center text-sm text-app-muted">Nothing scheduled.</p> : <ul className="divide-y divide-app-border">{due.data.map((f) => <li key={f.id}><ActionLink href={`${L}/${f.lead_id}`} className="flex items-center justify-between gap-2 py-2"><span className="min-w-0"><span className="block truncate text-sm font-semibold">{f.leads?.full_name}</span><span className="text-xs text-app-muted">{(FOLLOW_UP_TYPE_MAP as any)[f.type]}</span></span><span className={`shrink-0 text-xs ${new Date(f.scheduled_at) < new Date() ? "font-semibold text-danger" : "text-app-muted"}`}>{fmtDateTime(f.scheduled_at)}</span></ActionLink></li>)}</ul>}</QueryBoundary>
        </Section>
        <Section title="Recent status changes">
          <QueryBoundary q={changes}>{!changes.data?.length ? <p className="py-6 text-center text-sm text-app-muted">No changes yet.</p> : <ul className="divide-y divide-app-border">{changes.data.map((c) => <li key={c.id}><ActionLink href={`${L}/${c.lead_id}`} className="flex items-center justify-between gap-2 py-2"><span className="min-w-0"><span className="block truncate text-sm font-semibold">{c.leads?.full_name}</span><span className="text-xs text-app-muted">{nameOf(dir, c.changed_by) ?? "System"} · {relativeTime(c.created_at)}</span></span><span className="shrink-0 text-xs font-semibold">{STAGE_MAP[c.new_stage as keyof typeof STAGE_MAP]?.label}</span></ActionLink></li>)}</ul>}</QueryBoundary>
        </Section>
      </div>
    </div>
  );
}
