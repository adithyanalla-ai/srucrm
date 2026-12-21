"use client";
import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, AlertTriangle, Plug, XCircle, Lock } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory, nameOf, useRpc } from "@/hooks/useData";
import { api, useUpdateLead } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge, PriorityBadge } from "@/components/ui/badges";
import { Button, Card, EmptyState, Field, Input, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { ClosureDialog, VerifyAdmissionDialog } from "@/components/leads/Dialogs";
import { BarList, FunnelViz, QueryBoundary, Section, SourceDonut, Stat, StatGrid, TrendChart, useCharts, useRange, useStats } from "@/components/dashboard/parts";
import { ANALYTICS_SOURCE_LABELS, PIPELINE_COLUMNS, STAGE_MAP, type Stage } from "@/lib/constants";
import { cn, fmtDateTimeY, money, num, pct, relativeTime } from "@/lib/utils";
import { ImportWizard } from "@/components/import/ImportWizard";
import { useScope, withScope } from "@/hooks/useScope";

/* ───────── Kanban pipeline ───────── */
export function PipelineView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const { data: dir } = useDirectory(); const { toast } = useToast(); const { scope } = useScope();
  const [drag, setDrag] = useState<string | null>(null); const [over, setOver] = useState<string | null>(null); const [closing, setClosing] = useState<{ id: string; v: number; stage: Stage } | null>(null); const [verify, setVerify] = useState<{ id: string; name: string } | null>(null);
  const q = useQuery({ queryKey: ["pipeline", "cards", scope], queryFn: async () => unwrap(await withScope(supabaseBrowser().from("leads").select("id, full_name, programme, stage, priority, assigned_to, next_follow_up_at, version, updated_at").is("deleted_at", null), scope).order("updated_at", { ascending: false }).limit(1500)) as any[] });
  const upd = useUpdateLead({ quiet: true });
  const drop = (colKey: string) => {
    const col = PIPELINE_COLUMNS.find((c) => c.key === colKey)!; const card = q.data?.find((c) => c.id === drag); setDrag(null); setOver(null);
    if (!card || !col.dropStage || col.stages.includes(card.stage)) return;
    if (col.dropStage === "ADMISSION_CONFIRMED") { if (!admin) return toast("error", "Only an administrator can confirm an admission."); return setVerify({ id: card.id, name: card.full_name }); }
    upd.mutate({ id: card.id, expected_version: card.version, stage: col.dropStage }, { onSuccess: () => toast("success", `Moved to ${col.label}`) });
  };
  const closeCard = (card: any) => setClosing({ id: card.id, v: card.version, stage: "NOT_INTERESTED" });
  return (
    <div className="space-y-4">
      <PageHeader title="Lead Pipeline" description="Drag a card to change its stage. Every move is validated and saved by the server — if it's refused, the card goes back." />
      <div className="flex gap-3 overflow-x-auto pb-3" role="list">
        {PIPELINE_COLUMNS.map((col) => { const cards = (q.data ?? []).filter((c) => col.stages.includes(c.stage)); return (
          <div key={col.key} role="listitem" onDragOver={(e) => { if (col.dropStage) { e.preventDefault(); setOver(col.key); } }} onDragLeave={() => setOver(null)} onDrop={() => drop(col.key)} className={cn("w-64 shrink-0 rounded-xl border bg-slate-50 p-2 transition", over === col.key ? "border-brand-yellow bg-brand-cream" : "border-app-border")}>
            <div className="mb-2 flex items-center justify-between px-1"><h3 className="text-xs font-bold uppercase tracking-wide">{col.label}</h3><span className="rounded-full bg-white px-2 text-xs font-semibold text-app-muted">{cards.length}</span></div>
            <div className="max-h-[65vh] space-y-2 overflow-y-auto">{q.isLoading ? <Skeleton className="h-16" /> : cards.slice(0, 60).map((c) => (
              <div key={c.id} draggable={col.key !== "closed" && !(c.stage === "ADMISSION_CONFIRMED" && !admin)} onDragStart={() => setDrag(c.id)} onDragEnd={() => { setDrag(null); setOver(null); }} className="cursor-grab rounded-lg border border-app-border bg-white p-2.5 shadow-sm active:cursor-grabbing">
                <Link href={`/${admin ? "admin" : "counsellor"}/leads/${c.id}`} className="block truncate text-sm font-semibold hover:text-brand-accent">{c.full_name}</Link>
                <p className="truncate text-xs text-app-muted">{c.programme ?? "—"}{admin ? ` · ${nameOf(dir, c.assigned_to) ?? "Unassigned"}` : ""}</p>
                <div className="mt-1.5 flex items-center justify-between"><PriorityBadge priority={c.priority} />{col.key === "closed" ? <span className="text-[10px] text-app-muted">{STAGE_MAP[c.stage as Stage].label}</span> : <button className="text-[10px] font-semibold text-app-muted hover:text-danger" onClick={() => closeCard(c)}>Close…</button>}</div>
              </div>))}{cards.length > 60 && <p className="p-1 text-center text-[11px] text-app-muted">Showing 60 of {cards.length}. Use All Leads to see the rest.</p>}</div>
          </div>); })}
      </div>
      {closing && <ClosureDialog open onOpenChange={(o) => !o && setClosing(null)} stage={closing.stage} loading={upd.isPending} onConfirm={(reason) => upd.mutate({ id: closing.id, expected_version: closing.v, stage: closing.stage, closure_reason: reason }, { onSuccess: () => setClosing(null) })} />}
      {verify && <VerifyAdmissionDialog open onOpenChange={() => setVerify(null)} leadId={verify.id} name={verify.name} />}
    </div>
  );
}

/* ───────── Source analytics ───────── */
export function SourceAnalyticsView() {
  const r = useRange("30d"); const q = useRpc<any[]>(["sources", r.args], "crm_source_analytics", r.args); const charts = useCharts(r.args); const stats = useStats(r.args);
  const rows = q.data ?? []; const s = stats.data ?? {};
  return (
    <div className="space-y-4"><PageHeader title="Lead Sources" description={`${r.label}. Counts are unique students by ORIGINAL source; enquiries include repeat touchpoints.`} actions={r.ui} />
      <StatGrid><Stat label="Total enquiries" value={num(s.total_enquiries)} /><Stat label="Unique leads" value={num(s.total_unique)} /><Stat label="Repeat enquiries" value={num(s.duplicate_enquiries)} /><Stat label="Confirmed admissions" value={num(s.confirmed)} tone="green" /></StatGrid>
      <div className="grid gap-4 xl:grid-cols-3"><div className="xl:col-span-2"><Section title="Leads over time"><QueryBoundary q={charts}><TrendChart data={charts.data?.trend ?? []} /></QueryBoundary></Section></div><Section title="Source mix"><QueryBoundary q={charts}><SourceDonut data={charts.data?.by_source ?? []} /></QueryBoundary></Section></div>
      <Section title="Source quality" subtitle="Quality by source, not just volume"><QueryBoundary q={q}>{!rows.length ? <EmptyState title="No leads in this period" /> : <div className="overflow-x-auto"><table className="w-full min-w-[48rem] text-sm"><thead className="text-left text-[11px] uppercase text-app-muted"><tr>{["Source", "Enquiries", "Unique", "Repeat", "Contacted", "Interested", "Qualified", "Applications", "Admissions", "Lead→admission"].map((h) => <th key={h} className="px-2 py-2 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{rows.map((x) => <tr key={x.key}><td className="px-2 py-2 font-semibold">{ANALYTICS_SOURCE_LABELS[x.key] ?? x.key}</td><td className="px-2">{x.total_enquiries}</td><td className="px-2">{x.unique_leads}</td><td className="px-2">{x.duplicate_enquiries}</td><td className="px-2">{x.contacted}</td><td className="px-2">{x.interested}</td><td className="px-2">{x.qualified}</td><td className="px-2">{x.applications}</td><td className="px-2 font-semibold text-success">{x.confirmed}</td><td className="px-2">{pct(x.confirmed, x.unique_leads)}</td></tr>)}</tbody></table></div>}</QueryBoundary></Section>
      <div className="grid gap-4 xl:grid-cols-2"><Section title="Top districts"><QueryBoundary q={charts}><BarList data={(charts.data?.districts ?? []).map((d: any) => ({ name: d.name, count: d.count }))} /></QueryBoundary></Section><Section title="Funnel"><QueryBoundary q={charts}><FunnelViz data={charts.data?.funnel ?? []} /></QueryBoundary></Section></div>
    </div>
  );
}
export function CampaignAnalyticsView() {
  const r = useRange("30d"); const q = useRpc<any[]>(["campaigns", r.args], "crm_campaign_performance", r.args);
  const NA = <span className="text-app-muted" title="No verified advertising spend has been imported for this campaign">Not Available</span>;
  return (
    <div className="space-y-4"><PageHeader title="Campaign Performance" description="Cost metrics appear only when verified ad spend exists. Missing spend is shown as “Not Available” — never as zero." actions={r.ui} />
      <QueryBoundary q={q}>{!q.data?.length ? <EmptyState title="No campaign data in this period" /> : <Card className="overflow-x-auto p-0"><table className="w-full min-w-[60rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase text-app-muted"><tr>{["Campaign", "Source", "Leads", "Contacted", "Interested", "Qualified", "Applications", "Admissions", "Spend", "Cost / lead", "Cost / qualified", "Cost / admission"].map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{q.data.map((c, i) => <tr key={i}><td className="max-w-[16rem] truncate px-3 py-2 font-semibold" title={c.campaign}>{c.campaign}</td><td className="px-3">{ANALYTICS_SOURCE_LABELS[c.source] ?? c.source}</td><td className="px-3">{c.leads}</td><td className="px-3">{c.contacted}</td><td className="px-3">{c.interested}</td><td className="px-3">{c.qualified}</td><td className="px-3">{c.applications}</td><td className="px-3 font-semibold text-success">{c.confirmed}</td><td className="px-3">{c.spend == null ? NA : money(c.spend)}</td><td className="px-3">{c.cost_per_lead == null ? NA : money(c.cost_per_lead)}</td><td className="px-3">{c.cost_per_qualified == null ? NA : money(c.cost_per_qualified)}</td><td className="px-3">{c.cost_per_admission == null ? NA : money(c.cost_per_admission)}</td></tr>)}</tbody></table></Card>}</QueryBoundary></div>
  );
}

/* ───────── Reports ───────── */
export function ReportsView() {
  const r = useRange("30d"); const stats = useStats(r.args); const s = stats.data ?? {};
  const href = `/api/export/leads?from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}&scope=${r.scope}`;
  return (
    <div className="space-y-4"><PageHeader title="Reports" description="Summary for the selected period, with CSV export of the underlying leads." actions={r.ui} />
      <QueryBoundary q={stats}><Card className="space-y-3 p-4"><h3 className="font-bold">Admissions summary — {r.label}</h3>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">{[["Unique leads", s.total_unique], ["Contacted", s.contacted], ["Interested", s.interested], ["Qualified", s.qualified], ["Applications", s.applications], ["Admissions confirmed", s.confirmed], ["Closed", s.closed], ["Unassigned now", s.unassigned]].map(([k, v]) => <div key={k as string}><dt className="text-xs text-app-muted">{k}</dt><dd className="text-xl font-bold">{num(v as number)}</dd></div>)}</dl>
        <p className="text-xs text-app-muted">Lead → admission conversion: <b>{pct(s.confirmed, s.total_unique)}</b>. Milestones count students created in this period who have EVER reached the stage.</p>
        <a href={href} className="inline-flex h-9 items-center rounded-lg bg-brand-yellow px-4 text-sm font-semibold text-brand-charcoal hover:brightness-95">Download leads CSV</a></Card></QueryBoundary></div>
  );
}

/* ───────── Integrations ───────── */
const META: Record<string, { name: string; what: string; setup: string[] }> = {
  WEBSITE: { name: "SRU admissions website", what: "Canonical website → CRM path. The landing page's server sends each enquiry here (server-to-server; the token never reaches a browser). If the CRM app is briefly unreachable, the enquiry waits in a database outbox and is ingested automatically.", setup: ["Set WEBSITE_INGEST_TOKEN on this CRM (and optionally WEBSITE_WEBHOOK_SECRET).", "On the landing page project set CRM_LEAD_ENDPOINT=<the endpoint shown above> and CRM_LEAD_TOKEN to the same token as WEBSITE_INGEST_TOKEN (plus the CRM_OUTBOX_* variables for recovery).", "Press Test connection, then submit the website form once with a test student and confirm it appears here as Receiving leads."] },
  META_INSTAGRAM: { name: "Instagram Messaging (@sruraipurofficial)", what: "Instagram Direct Messages on the official SRU professional account, received through the official Meta webhook into the Social Inbox. Messages are enquiries, not leads, until staff convert them.", setup: ["Link the Instagram professional account to the SRU Facebook Page (Page settings → Linked accounts) and allow access to messages (Instagram → Settings → Messages and story replies → Connected tools).", "In the Meta app add the Instagram product, subscribe the webhook object “instagram” to the field “messages”, callback URL /api/webhooks/meta-messaging, verify token = META_MESSAGING_VERIFY_TOKEN.", "Set META_APP_SECRET, META_MESSAGING_VERIFY_TOKEN, META_MESSAGING_PAGE_ID, META_MESSAGING_PAGE_ACCESS_TOKEN and META_INSTAGRAM_ACCOUNT_ID, redeploy, then press Test connection.", "Replies from the CRM stay off until META_MESSAGING_SEND_ENABLED=true."] },
  META_FACEBOOK: { name: "Facebook Messenger", what: "Messenger conversations on the SRU Facebook Page, received through the official Meta webhook into the Social Inbox.", setup: ["In the Meta app add Messenger, subscribe the webhook object “page” to messages, message_deliveries, message_reads, message_echoes, callback URL /api/webhooks/meta-messaging, verify token = META_MESSAGING_VERIFY_TOKEN.", "Generate a long-lived Page access token with pages_messaging and set META_MESSAGING_PAGE_ACCESS_TOKEN and META_MESSAGING_PAGE_ID.", "Press Test connection, then Subscribe Page if the check says the Page is not subscribed."] },
  META_LEADS: { name: "Meta Lead Ads (inactive — no ads running)", what: "Instant Form leads via the official webhook and Graph API.", setup: ["Create a Meta app with the Webhooks product; subscribe the Page to leadgen.", "Callback URL: /api/webhooks/meta, verify token = META_VERIFY_TOKEN.", "Set META_APP_SECRET and a Page token with leads_retrieval, pages_manage_metadata, pages_show_list."] },
  META_MARKETING: { name: "Meta Marketing API (spend)", what: "Ad spend for cost metrics. Without it, cost fields show “Not Available”.", setup: ["Create a system-user token with ads_read.", "Set META_MARKETING_ACCESS_TOKEN and META_AD_ACCOUNT_ID."] },
  WHATSAPP: { name: "WhatsApp Business Cloud API", what: "Official WhatsApp Business number only — no unofficial scraping.", setup: ["Create a WhatsApp Business app in Meta for Developers.", "Webhook URL: /api/webhooks/whatsapp with WHATSAPP_VERIFY_TOKEN; subscribe to messages.", "Set WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET."] },
  AI_CALLING: { name: "AI calling provider", what: "Future: call outcomes pushed by an AI calling provider.", setup: ["No provider is connected. The endpoint /api/webhooks/ai-calling is ready; set AI_CALLING_WEBHOOK_SECRET when one is chosen."] },
};
const TONE: Record<string, "ok" | "neutral" | "warn" | "danger"> = { CONNECTED: "ok", NOT_CONFIGURED: "neutral", PERMISSION_REQUIRED: "warn", CONNECTION_ERROR: "danger" };
type Disp = { label: string; tone: "ok" | "neutral" | "warn" | "danger" | "info" };
/** Website status derived from real events, never from environment variables alone. */
function webDisp(vars: { set: boolean }[], serviceRole: boolean, row: any, sum: any): Disp {
  if (!vars.length || !vars.every((v) => v.set)) return { label: "Not configured", tone: "neutral" };
  if (!serviceRole || (sum?.exhausted ?? 0) > 0 || (row?.status === "CONNECTION_ERROR" && row?.last_error_at && (!sum?.lastProcessedAt || row.last_error_at > sum.lastProcessedAt))) return { label: "Action required", tone: "danger" };
  if (sum?.lastProcessedAt) return { label: "Receiving leads", tone: "ok" };
  return { label: "Configured", tone: "info" };
}
const LABEL: Record<string, string> = { CONNECTED: "Connected", NOT_CONFIGURED: "Not Configured", PERMISSION_REQUIRED: "Permission Required", CONNECTION_ERROR: "Connection Error" };
const ERR_HELP: Record<string, string> = {
  timeout: "The database was too slow. Press Retry now; if it repeats, check Supabase load.",
  schema_missing: "A database migration is missing. Run the latest migrations in the Supabase SQL Editor, then press Retry now.",
  permission: "A permission or key problem. Check SUPABASE_SERVICE_ROLE_KEY on this app, then press Retry now.",
  network: "A temporary network problem. It is retried automatically; press Retry now to force it.",
  validation: "The enquiry has data the CRM rejected. Open the website form values with the team; retrying will not change this.",
  unexpected: "An unexpected error. Press Retry now; if it fails again, contact Eject Solutions with the submission id.",
};
/** Website → CRM delivery monitor. Counts and sanitised error classes only: no student data, no payloads, no secrets. */
function WebsiteMonitor() {
  const { toast } = useToast(); const [busy, setBusy] = useState(false);
  const q = useQuery({ queryKey: ["delivery-overview"], refetchInterval: 30_000, queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_website_integration_overview", { p_days: 30 })) as any });
  const retry = async () => { setBusy(true); try { const r = await api<{ requeued: number; recovered: number; failed: number }>("/api/integrations/website/retry", "POST", {}); toast(r.failed ? "error" : "success", `${r.requeued} queued · ${r.recovered} recovered${r.failed ? ` · ${r.failed} still failing` : ""}`); q.refetch(); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(false); } };
  const d = q.data;
  return (
    <Card className="min-w-0 space-y-3 p-4" data-testid="website-monitor"><div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 flex-1 basis-64"><h3 className="font-bold">Website enquiry delivery (last 30 days)</h3><p className="text-xs text-app-muted">The CRM is the only destination. Enquiries that arrive while the CRM app is unreachable wait in the database outbox and are ingested automatically — never twice.</p></div>
      <Button size="sm" loading={busy} disabled={!d || (d.pending_recovery + d.failed) === 0} onClick={retry}>Retry now</Button></div>
      {q.isLoading ? <Skeleton className="h-16" /> : q.error ? <p className="text-xs text-danger">{(q.error as Error).message}</p> : <>
        <dl className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4 [&>div]:min-w-0">{[["Last enquiry received", d.last_received_at ? fmtDateTimeY(d.last_received_at) : "Never"], ["Processed", d.processed], ["Pending recovery", d.pending_recovery], ["Failed (needs attention)", d.failed], ["Last successful retry", d.last_recovery_at ? fmtDateTimeY(d.last_recovery_at) : "—"], ["Recovered by retry", d.recovered], ["Duplicate submissions prevented", d.replays_ignored + d.double_submits_kept_uncounted], ["Repeat enquiries recorded", d.repeat_enquiries]].map(([k, v]) => <div key={k as string}><dt className="text-app-muted">{k}</dt><dd className={`text-base font-bold ${k === "Failed (needs attention)" && v ? "text-danger" : ""}`}>{v as any}</dd></div>)}</dl>
        {d.problems.length > 0 && <ul className="divide-y divide-app-border text-xs">{d.problems.map((r: any) => <li key={r.id} className="space-y-0.5 py-1.5"><div className="flex flex-wrap items-center gap-2"><Badge tone={r.next_retry_at ? "warn" : "danger"}>{r.next_retry_at ? "waiting for retry" : "needs attention"}</Badge><code className="min-w-0 break-all font-mono text-[11px]">{r.submission_id}</code><span className="text-app-muted">{r.attempts} attempt(s) · received {relativeTime(r.received_at)}</span></div><p className="text-app-muted">{ERR_HELP[r.error_class ?? "unexpected"] ?? ERR_HELP.unexpected}</p></li>)}</ul>}</>}
    </Card>
  );
}
function SocialCardExtras({ p, q }: { p: "META_INSTAGRAM" | "META_FACEBOOK" | string; q: any }) {
  const { toast } = useToast(); const [busy, setBusy] = useState<string | null>(null); const plat = p === "META_INSTAGRAM" ? "INSTAGRAM" : "FACEBOOK"; const sum = q?.summary?.[p]; const ov = q?.social?.overview?.platforms?.[plat];
  const run = async (action: string) => { setBusy(action); try { const r = await api<any>("/api/integrations/social", "POST", { action, platform: plat }); toast("success", r.message ?? (action === "retry_failed" ? `${r.recovered ?? 0} recovered · ${r.failed ?? 0} still failing` : `${r.messages ?? 0} messages imported`)); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(null); } };
  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-2.5 text-xs" data-testid={`social-card-${p}`}>
      <div className="flex min-w-0 flex-wrap gap-x-2"><span className="text-app-muted">Webhook callback URL</span><code className="min-w-0 break-all">{q?.urls?.messagingWebhook}</code></div>
      <dl className="grid grid-cols-2 gap-2 [&>div]:min-w-0 [&_dd]:break-words"><div><dt className="text-app-muted">Last message received</dt><dd>{ov?.last_inbound_at ? fmtDateTimeY(ov.last_inbound_at) : "Never"}</dd></div><div><dt className="text-app-muted">Pending events</dt><dd>{sum?.pending ?? 0}</dd></div><div><dt className="text-app-muted">Failed events</dt><dd>{sum?.failed ?? 0}{sum?.exhausted ? ` (${sum.exhausted} out of retries)` : ""}</dd></div><div><dt className="text-app-muted">Replies from the CRM</dt><dd>{q?.social?.sendEnabled ? "Enabled" : "Off (META_MESSAGING_SEND_ENABLED)"}</dd></div></dl>
      {q?.social && !q.social.migrationApplied && <p className="text-warn">Migration 0027 has not been applied to this database yet.</p>}
      {p === "META_INSTAGRAM" && <p className="text-app-muted">Instagram webhook subscriptions are app-level; they are confirmed only when the first message arrives.</p>}
      <div className="flex flex-wrap gap-2">{p === "META_FACEBOOK" && <Button size="sm" loading={busy === "subscribe"} onClick={() => run("subscribe")}>Subscribe Page</Button>}<Button size="sm" loading={busy === "retry_failed"} disabled={!sum?.failed} onClick={() => run("retry_failed")}>Retry failed events</Button><Button size="sm" loading={busy === "sync_history"} onClick={() => run("sync_history")}>Sync recent history</Button></div>
    </div>
  );
}
export function IntegrationsView() {
  const { toast } = useToast(); const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["integrations"], queryFn: () => api<any>("/api/integrations/status", "GET") });
  const test = async (p: string) => { setBusy(p); try { const r = await api<{ status: string; message: string }>(`/api/integrations/${p}/test`, "POST", {}); toast(r.status === "CONNECTED" ? "success" : "error", r.message); q.refetch(); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(null); } };
  const rows: Record<string, any> = Object.fromEntries((q.data?.rows ?? []).map((r: any) => [r.provider, r]));
  return (
    <div className="space-y-4"><PageHeader title="Integrations" description="Statuses are real. “Connected” appears only after a verified call or a real event — nothing is simulated. Secrets live in server environment variables and are never shown here." />
      {q.data && !q.data.serviceRole && <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-warn">SUPABASE_SERVICE_ROLE_KEY is not set on the server, so webhooks and integration status cannot work yet.</Card>}
      {q.isLoading ? <Skeleton className="h-64" /> : <div className="grid gap-4 lg:grid-cols-2">{Object.entries(META).map(([p, m]) => { const row = rows[p]; const vars: { name: string; set: boolean }[] = q.data?.present?.[p] ?? []; const status = row?.status ?? "NOT_CONFIGURED"; const failed = q.data?.failedBy?.[p] ?? 0; const sum = q.data?.summary?.[p]; const web = p === "WEBSITE"; const disp: Disp = web ? webDisp(vars, !!q.data?.serviceRole, row, sum) : { label: LABEL[status], tone: TONE[status] };
        return <Card key={p} className="min-w-0 space-y-3 p-4"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><h3 className="flex items-center gap-2 font-bold"><Plug className="h-4 w-4 text-brand-accent" />{m.name}</h3><p className="mt-0.5 text-xs text-app-muted">{m.what}</p></div><Badge tone={disp.tone} dot>{disp.label}</Badge></div>
          {web && <dl className="space-y-1 rounded-lg bg-slate-50 p-2.5 text-xs">{[...(p === "WEBSITE" ? [["Website", q.data?.urls?.website]] : []), ["CRM endpoint", q.data?.urls?.websiteEndpoint]].map(([k, v]) => <div key={k} className="flex flex-wrap justify-between gap-x-3"><dt className="text-app-muted">{k}</dt><dd className="break-all font-mono text-[11px]">{v || "—"}</dd></div>)}</dl>}
          <ul className="space-y-1 text-xs">{vars.map((v) => <li key={v.name} className="flex min-w-0 items-center gap-1.5">{v.set ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <XCircle className="h-3.5 w-3.5 text-app-muted" />}<code className="min-w-0 break-all font-mono">{v.name}</code><span className="text-app-muted">{v.set ? "set" : "not set"}</span></li>)}</ul>
          <dl className="grid grid-cols-2 gap-2 text-xs"><div><dt className="text-app-muted">Last received enquiry</dt><dd>{sum?.lastReceivedAt ? fmtDateTimeY(sum.lastReceivedAt) : "Never"}</dd></div><div><dt className="text-app-muted">Last processed event</dt><dd>{sum?.lastProcessedAt ? fmtDateTimeY(sum.lastProcessedAt) : (row?.last_success_at ? fmtDateTimeY(row.last_success_at) : "Never")}</dd></div><div><dt className="text-app-muted">Failed events</dt><dd className={failed ? "font-semibold text-danger" : ""}>{failed}</dd></div><div><dt className="text-app-muted">Retry status</dt><dd>{!failed ? "Nothing waiting" : `${sum?.retrying ?? 0} retrying automatically${sum?.exhausted ? `, ${sum.exhausted} need attention` : ""}`}</dd></div></dl>
          {row?.last_error && <p className="flex gap-1.5 rounded-lg bg-red-50 p-2 text-xs text-danger"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{row.last_error}<span className="block text-[10px] text-app-muted">{row.last_error_at ? relativeTime(row.last_error_at) : ""}</span></span></p>}
          {p.startsWith("META_") && !p.includes("LEADS") && !p.includes("MARKETING") && <SocialCardExtras p={p} q={q.data} />}
          <details className="text-xs"><summary className="cursor-pointer font-semibold text-brand-accent">Setup instructions</summary><ol className="mt-1.5 list-decimal space-y-1 pl-4 text-app-muted">{m.setup.map((s) => <li key={s}>{s}</li>)}</ol></details>
          <Button size="sm" loading={busy === p} onClick={() => test(p)}>Test connection</Button></Card>; })}</div>}
      <WebsiteMonitor />
    </div>
  );
}

/* ───────── Import / export ───────── */
export function ImportExportView() {
  return (
    <div className="space-y-4"><PageHeader title="Import Leads" description="Bulk-import students from Excel or CSV in four steps. Importing records leads only; it never sends a message, e-mail or call." />
      <ImportWizard />
      <Card className="space-y-2 p-4"><h3 className="font-bold">Export</h3><p className="text-sm text-app-muted">Exports are limited to administrators and recorded in the audit log. Use the Export button on All Leads to download the current (filtered) list.</p></Card>
    </div>
  );
}

/* ───────── Settings ───────── */
export function SettingsView() {
  const { toast } = useToast(); const q = useQuery({ queryKey: ["settings", "all"], queryFn: async () => Object.fromEntries((unwrap(await supabaseBrowser().from("app_settings").select("key, value")) as any[]).map((r) => [r.key, r.value])) });
  const [months, setMonths] = useState<string>();
  const save = async (body: object, ok: string) => { try { await api("/api/settings", "POST", body); q.refetch(); toast("success", ok); } catch (e) { toast("error", (e as Error).message); } };
  const auto = q.data?.auto_assignment?.enabled === true; const ret = q.data?.retention?.months ?? 36;
  return (
    <div className="space-y-4"><PageHeader title="Settings" />
      <Link href="/admin/settings/data-management" className="block rounded-xl border border-app-border bg-white p-4 shadow-card hover:border-brand-yellow"><h3 className="font-semibold">Data Management →</h3><p className="text-sm text-app-muted">Test data cleanup, test-data marking and the lead-assignment audit.</p></Link>
      <QueryBoundary q={q}><Card className="divide-y divide-app-border p-0">
        <div className="flex items-center justify-between gap-3 p-4"><div><h3 className="font-semibold">Automatic lead assignment</h3><p className="text-sm text-app-muted">New leads are assigned round-robin to active, available counsellors. Daily targets are used for performance monitoring only and never restrict assignment. When off, leads wait in Unassigned.</p></div><Button aria-pressed={auto} variant={auto ? "primary" : "secondary"} onClick={() => save({ key: "auto_assignment", value: { enabled: !auto } }, `Automatic assignment ${!auto ? "on" : "off"}`)}>{auto ? "On" : "Off"}</Button></div>
        <div className="flex flex-wrap items-end justify-between gap-3 p-4"><div><h3 className="font-semibold">Data retention</h3><p className="text-sm text-app-muted">Leads that are closed or inactive for this long are flagged for review and anonymisation. Nothing is deleted automatically.</p></div><div className="flex items-end gap-2"><Field label="Months"><Input type="number" min={6} max={120} className="w-24" value={months ?? ret} onChange={(e) => setMonths(e.target.value)} /></Field><Button onClick={() => save({ key: "retention", value: { months: Number(months ?? ret) } }, "Retention updated")}>Save</Button></div></div>
        <div className="p-4 text-sm"><h3 className="font-semibold">Account security</h3><p className="mt-1 text-app-muted">Public registration is disabled; only administrators can create counsellors. Disable “Allow new users to sign up” in Supabase Auth settings as well (see README).</p></div>
      </Card></QueryBoundary></div>
  );
}

/* ───────── Audit logs ───────── */
export function AuditLogsView() {
  const { data: dir } = useDirectory(); const [action, setAction] = useState(""); const [page, setPage] = useState(0);
  const q = useQuery({ queryKey: ["audit", action, page], queryFn: async () => { let b: any = supabaseBrowser().from("audit_logs").select("*", { count: "exact" }).order("created_at", { ascending: false }).range(page * 50, page * 50 + 49); if (action) b = b.eq("action", action); const r = await b; if (r.error) throw new Error(r.error.message); return { rows: r.data as any[], total: r.count ?? 0 }; } });
  const actions = useQuery({ queryKey: ["audit", "actions"], queryFn: async () => [...new Set(((unwrap(await supabaseBrowser().from("audit_logs").select("action").order("created_at", { ascending: false }).limit(500)) as any[]) ?? []).map((r) => r.action))] as string[] });
  return (
    <div className="space-y-4"><PageHeader title="Audit Logs" description="Append-only record of sensitive actions. Entries cannot be edited or deleted." actions={<Select aria-label="Action" value={action} onChange={(e) => { setAction(e.target.value); setPage(0); }}><option value="">All actions</option>{(actions.data ?? []).map((a) => <option key={a}>{a}</option>)}</Select>} />
      <QueryBoundary q={q}>{!q.data?.rows.length ? <EmptyState title="No audit entries" /> : <Card className="overflow-x-auto p-0"><table className="w-full min-w-[44rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase text-app-muted"><tr>{["When", "Who", "Action", "Entity", "Details"].map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{q.data.rows.map((a) => <tr key={a.id}><td className="whitespace-nowrap px-3 py-2 text-xs">{fmtDateTimeY(a.created_at)}</td><td className="px-3 text-xs">{nameOf(dir, a.actor_id) ?? "System"}</td><td className="px-3 font-mono text-xs">{a.action}</td><td className="px-3 text-xs">{a.entity}{a.entity_id ? ` · ${String(a.entity_id).slice(0, 8)}` : ""}</td><td className="max-w-sm truncate px-3 font-mono text-[11px] text-app-muted" title={JSON.stringify(a.details)}>{JSON.stringify(a.details)}</td></tr>)}</tbody></table>
        <div className="flex items-center justify-between border-t border-app-border px-3 py-2 text-xs text-app-muted"><span>{q.data.total} entries</span><div className="flex gap-2"><Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Button><Button size="sm" disabled={(page + 1) * 50 >= q.data.total} onClick={() => setPage(page + 1)}>Next</Button></div></div></Card>}</QueryBoundary></div>
  );
}
void Lock;
