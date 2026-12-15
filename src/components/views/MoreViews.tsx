"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, AlertTriangle, Plug, XCircle, Lock } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory, nameOf, useRpc } from "@/hooks/useData";
import { api, useInvalidateCrm, useUpdateLead } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge, PriorityBadge } from "@/components/ui/badges";
import { Button, Card, EmptyState, Field, Input, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { ClosureDialog, VerifyAdmissionDialog } from "@/components/leads/Dialogs";
import { BarList, FunnelViz, QueryBoundary, Section, SourceDonut, Stat, StatGrid, TrendChart, useCharts, useRange, useStats } from "@/components/dashboard/parts";
import { ANALYTICS_SOURCE_LABELS, PIPELINE_COLUMNS, STAGE_MAP, type Stage } from "@/lib/constants";
import { cn, fmtDateTimeY, money, num, pct, relativeTime } from "@/lib/utils";
import { normaliseIndianMobile } from "@/lib/phone";

/* ───────── Kanban pipeline ───────── */
export function PipelineView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const { data: dir } = useDirectory(); const { toast } = useToast();
  const [drag, setDrag] = useState<string | null>(null); const [over, setOver] = useState<string | null>(null); const [closing, setClosing] = useState<{ id: string; v: number; stage: Stage } | null>(null); const [verify, setVerify] = useState<{ id: string; name: string } | null>(null);
  const q = useQuery({ queryKey: ["pipeline", "cards"], queryFn: async () => unwrap(await supabaseBrowser().from("leads").select("id, full_name, programme, stage, priority, assigned_to, next_follow_up_at, version, updated_at").is("deleted_at", null).order("updated_at", { ascending: false }).limit(1500)) as any[] });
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
          <div key={col.key} role="listitem" onDragOver={(e) => { if (col.dropStage) { e.preventDefault(); setOver(col.key); } }} onDragLeave={() => setOver(null)} onDrop={() => drop(col.key)} className={cn("w-64 shrink-0 rounded-xl border bg-slate-50 p-2 transition", over === col.key ? "border-brand-orange bg-orange-50" : "border-app-border")}>
            <div className="mb-2 flex items-center justify-between px-1"><h3 className="text-xs font-bold uppercase tracking-wide">{col.label}</h3><span className="rounded-full bg-white px-2 text-xs font-semibold text-app-muted">{cards.length}</span></div>
            <div className="max-h-[65vh] space-y-2 overflow-y-auto">{q.isLoading ? <Skeleton className="h-16" /> : cards.slice(0, 60).map((c) => (
              <div key={c.id} draggable={col.key !== "closed" && !(c.stage === "ADMISSION_CONFIRMED" && !admin)} onDragStart={() => setDrag(c.id)} onDragEnd={() => { setDrag(null); setOver(null); }} className="cursor-grab rounded-lg border border-app-border bg-white p-2.5 shadow-sm active:cursor-grabbing">
                <Link href={`/${admin ? "admin" : "counsellor"}/leads/${c.id}`} className="block truncate text-sm font-semibold hover:text-brand-orange">{c.full_name}</Link>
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
  const href = `/api/export/leads?from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}`;
  return (
    <div className="space-y-4"><PageHeader title="Reports" description="Summary for the selected period, with CSV export of the underlying leads." actions={r.ui} />
      <QueryBoundary q={stats}><Card className="space-y-3 p-4"><h3 className="font-bold">Admissions summary — {r.label}</h3>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">{[["Unique leads", s.total_unique], ["Contacted", s.contacted], ["Interested", s.interested], ["Qualified", s.qualified], ["Applications", s.applications], ["Admissions confirmed", s.confirmed], ["Closed", s.closed], ["Unassigned now", s.unassigned]].map(([k, v]) => <div key={k as string}><dt className="text-xs text-app-muted">{k}</dt><dd className="text-xl font-bold">{num(v as number)}</dd></div>)}</dl>
        <p className="text-xs text-app-muted">Lead → admission conversion: <b>{pct(s.confirmed, s.total_unique)}</b>. Milestones count students created in this period who have EVER reached the stage.</p>
        <a href={href} className="inline-flex h-9 items-center rounded-lg bg-gradient-to-r from-brand-orange to-brand-red px-4 text-sm font-semibold text-white">Download leads CSV</a></Card></QueryBoundary></div>
  );
}

/* ───────── Integrations ───────── */
const META: Record<string, { name: string; what: string; setup: string[] }> = {
  WEBSITE: { name: "Website landing page", what: "Receives enquiries from the SRU landing page. Formspree keeps working as the primary delivery.", setup: ["Set WEBSITE_INGEST_TOKEN on this CRM.", "On the landing page set NEXT_PUBLIC_LEAD_DELIVERY=server, CRM_LEAD_ENDPOINT=<this CRM>/api/leads/website and CRM_LEAD_TOKEN to the same token.", "Submit the form once and confirm the lead appears."] },
  FORMSPREE: { name: "Formspree webhook (optional)", what: "Optional second route: Formspree forwards each submission here.", setup: ["Requires a Formspree plan with webhooks.", "Set FORMSPREE_WEBHOOK_TOKEN and point the Formspree webhook to /api/webhooks/formspree?token=…"] },
  META_LEADS: { name: "Meta Lead Ads", what: "Instant Form leads via the official webhook and Graph API.", setup: ["Create a Meta app with the Webhooks product; subscribe the Page to leadgen.", "Callback URL: /api/webhooks/meta, verify token = META_VERIFY_TOKEN.", "Set META_APP_SECRET and a Page token with leads_retrieval, pages_manage_metadata, pages_show_list."] },
  META_MARKETING: { name: "Meta Marketing API (spend)", what: "Ad spend for cost metrics. Without it, cost fields show “Not Available”.", setup: ["Create a system-user token with ads_read.", "Set META_MARKETING_ACCESS_TOKEN and META_AD_ACCOUNT_ID."] },
  WHATSAPP: { name: "WhatsApp Business Cloud API", what: "Official WhatsApp Business number only — no unofficial scraping.", setup: ["Create a WhatsApp Business app in Meta for Developers.", "Webhook URL: /api/webhooks/whatsapp with WHATSAPP_VERIFY_TOKEN; subscribe to messages.", "Set WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_APP_SECRET."] },
  AI_CALLING: { name: "AI calling provider", what: "Future: call outcomes pushed by an AI calling provider.", setup: ["No provider is connected. The endpoint /api/webhooks/ai-calling is ready; set AI_CALLING_WEBHOOK_SECRET when one is chosen."] },
};
const TONE: Record<string, "ok" | "neutral" | "warn" | "danger"> = { CONNECTED: "ok", NOT_CONFIGURED: "neutral", PERMISSION_REQUIRED: "warn", CONNECTION_ERROR: "danger" };
const LABEL: Record<string, string> = { CONNECTED: "Connected", NOT_CONFIGURED: "Not Configured", PERMISSION_REQUIRED: "Permission Required", CONNECTION_ERROR: "Connection Error" };
export function IntegrationsView() {
  const { toast } = useToast(); const [busy, setBusy] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["integrations"], queryFn: () => api<any>("/api/integrations/status", "GET") });
  const test = async (p: string) => { setBusy(p); try { const r = await api<{ status: string; message: string }>(`/api/integrations/${p}/test`, "POST", {}); toast(r.status === "CONNECTED" ? "success" : "error", r.message); q.refetch(); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(null); } };
  const rows: Record<string, any> = Object.fromEntries((q.data?.rows ?? []).map((r: any) => [r.provider, r]));
  return (
    <div className="space-y-4"><PageHeader title="Integrations" description="Statuses are real. “Connected” appears only after a verified call or a real event — nothing is simulated. Secrets live in server environment variables and are never shown here." />
      {q.data && !q.data.serviceRole && <Card className="border-amber-200 bg-amber-50 p-3 text-sm text-warn">SUPABASE_SERVICE_ROLE_KEY is not set on the server, so webhooks and integration status cannot work yet.</Card>}
      {q.isLoading ? <Skeleton className="h-64" /> : <div className="grid gap-4 lg:grid-cols-2">{Object.entries(META).map(([p, m]) => { const row = rows[p]; const vars: { name: string; set: boolean }[] = q.data?.present?.[p] ?? []; const status = row?.status ?? "NOT_CONFIGURED"; const failed = q.data?.failedBy?.[p] ?? 0;
        return <Card key={p} className="space-y-3 p-4"><div className="flex items-start justify-between gap-2"><div><h3 className="flex items-center gap-2 font-bold"><Plug className="h-4 w-4 text-brand-orange" />{m.name}</h3><p className="mt-0.5 text-xs text-app-muted">{m.what}</p></div><Badge tone={TONE[status]} dot>{LABEL[status]}</Badge></div>
          <ul className="space-y-1 text-xs">{vars.map((v) => <li key={v.name} className="flex items-center gap-1.5">{v.set ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <XCircle className="h-3.5 w-3.5 text-app-muted" />}<code className="font-mono">{v.name}</code><span className="text-app-muted">{v.set ? "set" : "not set"}</span></li>)}</ul>
          <dl className="grid grid-cols-2 gap-2 text-xs"><div><dt className="text-app-muted">Last successful event</dt><dd>{row?.last_success_at ? fmtDateTimeY(row.last_success_at) : "Never"}</dd></div><div><dt className="text-app-muted">Failed events</dt><dd className={failed ? "font-semibold text-danger" : ""}>{failed}</dd></div></dl>
          {row?.last_error && <p className="flex gap-1.5 rounded-lg bg-red-50 p-2 text-xs text-danger"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /><span>{row.last_error}<span className="block text-[10px] text-app-muted">{row.last_error_at ? relativeTime(row.last_error_at) : ""}</span></span></p>}
          <details className="text-xs"><summary className="cursor-pointer font-semibold text-brand-orange">Setup instructions</summary><ol className="mt-1.5 list-decimal space-y-1 pl-4 text-app-muted">{m.setup.map((s) => <li key={s}>{s}</li>)}</ol></details>
          <Button size="sm" loading={busy === p} onClick={() => test(p)}>Test connection</Button></Card>; })}</div>}
    </div>
  );
}

/* ───────── Import / export ───────── */
const FIELDS = [["full_name", "Name"], ["mobile", "Mobile"], ["email", "Email"], ["alternate_mobile", "Alternate mobile"], ["state", "State"], ["district", "District"], ["qualification", "Qualification"], ["stream", "Stream"], ["programme", "Programme"], ["preferred_language", "Language"], ["campaign_name", "Campaign"]] as const;
const GUESS: Record<string, RegExp> = { full_name: /^(full.?name|student.?name|name)$/i, mobile: /(mobile|phone|contact|whatsapp)/i, email: /e.?mail/i, alternate_mobile: /(alt|alternate|parent)/i, state: /^state/i, district: /(district|city)/i, qualification: /(qualif|class|grade)/i, stream: /stream/i, programme: /(programme|program|course)/i, preferred_language: /lang/i, campaign_name: /campaign/i };
export function ImportExportView() {
  const [rows, setRows] = useState<Record<string, string>[]>([]); const [headers, setHeaders] = useState<string[]>([]); const [map, setMap] = useState<Record<string, string>>({}); const [fileName, setFileName] = useState(""); const [consent, setConsent] = useState(false); const [label, setLabel] = useState(""); const [campaign, setCampaign] = useState(""); const [busy, setBusy] = useState(false); const [result, setResult] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const inv = useInvalidateCrm(); const ref = useRef<HTMLInputElement>(null);
  const load = async (f: File) => {
    setErr(null); setResult(null);
    if (f.size > 5_000_000) return setErr("File is larger than 5 MB. Split it into smaller files.");
    try {
      let data: Record<string, string>[];
      if (/\.csv$/i.test(f.name)) { const Papa = (await import("papaparse")).default; const res = Papa.parse<Record<string, string>>(await f.text(), { header: true, skipEmptyLines: "greedy" }); data = res.data; }
      else if (/\.xlsx?$/i.test(f.name)) { const X = await import("xlsx"); const wb = X.read(await f.arrayBuffer(), { type: "array" }); data = X.utils.sheet_to_json<Record<string, string>>(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: false }); }
      else return setErr("Upload a .csv, .xlsx or .xls file.");
      if (!data.length) return setErr("The file has no data rows.");
      if (data.length > 5000) return setErr("A file can hold at most 5,000 rows. Split it and import in parts.");
      const hs = Object.keys(data[0]); setHeaders(hs); setRows(data); setFileName(f.name);
      setMap(Object.fromEntries(FIELDS.map(([k]) => [k, hs.find((h) => GUESS[k].test(h) && !(k === "mobile" && GUESS.alternate_mobile.test(h))) ?? ""]).filter(([, v]) => v)));
    } catch { setErr("This file could not be read. Check it is a valid spreadsheet."); }
  };
  const mapped = rows.map((r) => Object.fromEntries(FIELDS.map(([k]) => [k, map[k] ? String(r[map[k]] ?? "").trim() : ""])));
  const valid = mapped.filter((m) => normaliseIndianMobile(m.mobile) || /^\S+@\S+\.\S+$/.test(m.email)).length;
  const run = async () => { setBusy(true); setErr(null); try { const r = await api<any>("/api/import", "POST", { rows: mapped, file_name: fileName, source_label: label || undefined, campaign_name: campaign || undefined, consent_confirmed: true }); let failed_rows: any[] = []; if (r.failed > 0 && r.job_id) { const j = await supabaseBrowser().from("import_jobs").select("failed_rows").eq("id", r.job_id).maybeSingle(); failed_rows = (j.data?.failed_rows as any[]) ?? []; } setResult({ ...r, failed_rows }); inv(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const failedCsv = () => { if (!result?.failed_rows?.length) return; const csv = ["row,reason", ...result.failed_rows.map((f: any) => `${f.row + 1},"${String(f.error).replace(/"/g, '""')}"`)].join("\n"); const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "failed-rows.csv"; a.click(); };
  return (
    <div className="space-y-4"><PageHeader title="Import & Export" description="Only import students who have agreed to be contacted by the university." />
      <Card className="space-y-4 p-4"><h3 className="font-bold">Import leads</h3>
        {err && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-danger">{err}</div>}
        {!rows.length ? <><input ref={ref} type="file" accept=".csv,.xlsx,.xls" aria-label="Choose file" className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-orange-50 file:px-3 file:py-2 file:font-semibold file:text-brand-orange" onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} /><p className="text-xs text-app-muted">CSV or Excel, up to 5,000 rows and 5 MB. The first row must be column headings.</p></> : !result ? <>
          <p className="text-sm"><b>{fileName}</b> — {rows.length} rows, {valid} with a usable mobile or email.</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{FIELDS.map(([k, l]) => <Field key={k} label={l + (k === "full_name" ? " *" : "")}><Select value={map[k] ?? ""} onChange={(e) => setMap({ ...map, [k]: e.target.value })}><option value="">— not in file —</option>{headers.map((h) => <option key={h}>{h}</option>)}</Select></Field>)}</div>
          <div className="grid gap-2 sm:grid-cols-2"><Field label="Source label (optional)"><Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Education fair, Jan 2027" /></Field><Field label="Campaign (optional)"><Input value={campaign} onChange={(e) => setCampaign(e.target.value)} /></Field></div>
          <div className="overflow-x-auto rounded-lg border border-app-border"><table className="w-full text-xs"><thead className="bg-slate-50 text-left"><tr>{FIELDS.filter(([k]) => map[k]).map(([k, l]) => <th key={k} className="px-2 py-1.5">{l}</th>)}</tr></thead><tbody>{mapped.slice(0, 5).map((m, i) => <tr key={i} className="border-t border-app-border">{FIELDS.filter(([k]) => map[k]).map(([k]) => <td key={k} className="max-w-[10rem] truncate px-2 py-1">{(m as any)[k]}</td>)}</tr>)}</tbody></table><p className="border-t border-app-border px-2 py-1 text-[11px] text-app-muted">Preview of the first 5 rows. Duplicates are merged into existing leads, never duplicated.</p></div>
          <label className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#F58220]" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>I confirm these students have given permission to be contacted by Shri Rawatpura Sarkar University about admissions.</span></label>
          <div className="flex gap-2"><Button onClick={() => { setRows([]); setMap({}); }}>Choose another file</Button><Button variant="primary" disabled={!consent || !map.full_name || !valid} loading={busy} onClick={run}>Import {valid} leads</Button></div></> : <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4"><Stat label="Created" value={result.created ?? 0} tone="green" /><Stat label="Merged into existing" value={result.merged ?? 0} /><Stat label="Failed" value={result.failed ?? 0} tone={result.failed ? "red" : undefined} /><Stat label="Rows" value={result.total ?? rows.length} /></div>
          {result.failed_rows?.length > 0 && <div className="space-y-1.5"><p className="text-sm font-semibold text-danger">Rows that could not be imported</p><ul className="max-h-40 overflow-y-auto rounded-lg bg-red-50 p-2 text-xs">{result.failed_rows.slice(0, 50).map((f: any) => <li key={f.row}>Row {f.row + 1}: {f.error}</li>)}</ul><Button size="sm" onClick={failedCsv}>Download failed rows</Button></div>}
          <Button onClick={() => { setRows([]); setResult(null); setConsent(false); }}>Import another file</Button></>}
      </Card>
      <Card className="space-y-2 p-4"><h3 className="font-bold">Export</h3><p className="text-sm text-app-muted">Exports are limited to administrators and recorded in the audit log. Use the Export button on All Leads to export a filtered list.</p><a href="/api/export/leads" className="inline-flex h-9 items-center rounded-lg border border-app-border px-4 text-sm font-semibold hover:bg-slate-50">Export all leads (CSV)</a></Card>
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
      <QueryBoundary q={q}><Card className="divide-y divide-app-border p-0">
        <div className="flex items-center justify-between gap-3 p-4"><div><h3 className="font-semibold">Automatic lead assignment</h3><p className="text-sm text-app-muted">New leads are assigned round-robin to available counsellors who are under their daily capacity. When off, leads wait in Unassigned.</p></div><Button aria-pressed={auto} variant={auto ? "primary" : "secondary"} onClick={() => save({ key: "auto_assignment", value: { enabled: !auto } }, `Automatic assignment ${!auto ? "on" : "off"}`)}>{auto ? "On" : "Off"}</Button></div>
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
