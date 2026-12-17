"use client";
import { BLANK_FORM_URL } from "@/lib/applications/template";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Download, Eye, FileDown, FileText, History, Pencil, Plus, ShieldCheck, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { Stat, StatGrid } from "@/components/dashboard/parts";
import { nameOf, useDirectory } from "@/hooks/useData";
import { useScope } from "@/hooks/useScope";
import { appHref, effectiveStatus, useApplicationList, useApplicationStats, type AppRow } from "@/hooks/useApplications";
import { APP_STATUS_LABEL } from "@/lib/applications/template";
import { PROGRAMMES } from "@/lib/constants";
import { fmtDateTime, formatPhone } from "@/lib/utils";
import { CreateApplicationDialog } from "./CreateApplicationDialog";
import { statusTone } from "./ApplicationDetail";

const V = { NOT_STARTED: ["—", "neutral"], PENDING: ["Pending", "warn"], VERIFIED: ["Verified", "ok"], REJECTED: ["Rejected", "danger"] } as const;
const vb = (s: string) => { const [l, t] = V[s as keyof typeof V] ?? V.NOT_STARTED; return <Badge tone={t as "neutral"}>{l}</Badge>; };

function Actions({ a, role }: { a: AppRow; role: "ADMIN" | "COUNSELLOR" }) {
  const href = appHref(role, a.id); const st = effectiveStatus(a); const admin = role === "ADMIN";
  const submitted = !!a.submitted_at || ["SUBMITTED", "FORM_RECEIVED", "DOCUMENTS_PENDING", "UNDER_REVIEW", "APPROVED", "REJECTED"].includes(st);
  const terminal = ["APPROVED", "REJECTED", "WITHDRAWN"].includes(st);
  const cls = "rounded-md p-1.5 text-app-muted hover:bg-slate-100 hover:text-brand-orange";
  const L = ({ to, label, children }: { to: string; label: string; children: React.ReactNode }) => <Link href={to} className={cls} aria-label={label} title={label}>{children}</Link>;
  return (
    <div className="flex items-center gap-0.5">
      <L to={href} label="View application"><Eye className="h-4 w-4" /></L>
      {a.method === "ONLINE" && st === "DRAFT" && <L to={href} label="Edit draft"><Pencil className="h-4 w-4" /></L>}
      {a.method === "OFFLINE" && !terminal && <L to={`${href}#documents`} label="Upload completed form"><Upload className="h-4 w-4" /></L>}
      {a.method && <L to={`${href}#documents`} label="View documents"><FileText className="h-4 w-4" /></L>}
      {a.method && <a className={cls} href={`/api/applications/${a.id}/pdf`} aria-label="Download application PDF" title="Download application PDF"><FileDown className="h-4 w-4" /></a>}
      {admin && submitted && !terminal && <L to={href} label="Verify application"><ShieldCheck className="h-4 w-4" /></L>}
      <L to={`${href}#history`} label="View application history"><History className="h-4 w-4" /></L>
    </div>
  );
}

export function ApplicationsManager({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const { scope, setScope } = useScope(); const { data: dir } = useDirectory();
  const list = useApplicationList(); const stats = useApplicationStats();
  const [create, setCreate] = useState(false);
  const [f, setF] = useState({ method: "", programme: "", counsellor: "", status: "", docs: "", from: "", to: "" });
  const rows = useMemo(() => (list.data ?? []).filter((a) => {
    if (f.method && (a.method ?? "MANUAL") !== f.method) return false; if (f.programme && a.programme !== f.programme) return false;
    if (f.counsellor && a.leads?.assigned_to !== f.counsellor) return false; if (f.status && effectiveStatus(a) !== f.status) return false; if (f.docs && a.document_status !== f.docs) return false;
    const d = a.submitted_at ?? a.created_at; if (f.from && d < f.from) return false; if (f.to && d > `${f.to}T23:59:59`) return false; return true;
  }), [list.data, f]);
  const s = stats.data; const n = (v: number | undefined) => (v ?? 0).toLocaleString("en-IN");
  const counsellors = (dir ?? []).filter((u) => u.role === "COUNSELLOR");
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="space-y-4">
      <PageHeader title="Applications" description="Manage online and offline admission applications." actions={<><a className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border bg-white px-3.5 text-sm font-semibold hover:bg-slate-50" href={BLANK_FORM_URL}><Download className="h-4 w-4" />Download blank form</a><Button variant="primary" onClick={() => setCreate(true)}><Plus className="h-4 w-4" />Create application</Button></>} />
      <StatGrid>
        <Stat label="Total submitted" value={n(s?.total_submitted)} /><Stat label="Online submitted" value={n(s?.online_submitted)} /><Stat label="Offline received" value={n(s?.offline_received)} />
        <Stat label="Drafts" value={n(s?.drafts)} /><Stat label="Awaiting offline form" value={n(s?.awaiting_offline)} tone="orange" /><Stat label="Under review" value={n(s?.under_review)} />
        <Stat label="Documents pending" value={n(s?.documents_pending)} tone="orange" /><Stat label="Approved" value={n(s?.approved)} tone="green" /><Stat label="Rejected" value={n(s?.rejected)} tone="red" />
      </StatGrid>
      <Card className="p-3"><div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
        <Select aria-label="Method" value={f.method} onChange={up("method")}><option value="">All methods</option><option value="ONLINE">Online</option><option value="OFFLINE">Offline</option><option value="MANUAL">Manual tracking</option></Select>
        <Select aria-label="Programme" value={f.programme} onChange={up("programme")}><option value="">All programmes</option>{PROGRAMMES.map((p) => <option key={p}>{p}</option>)}</Select>
        {admin && <Select aria-label="Counsellor" value={f.counsellor} onChange={up("counsellor")}><option value="">All counsellors</option>{counsellors.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</Select>}
        <Select aria-label="Application status" value={f.status} onChange={up("status")}><option value="">All statuses</option>{Object.entries(APP_STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <Select aria-label="Document verification" value={f.docs} onChange={up("docs")}><option value="">All document states</option><option value="NOT_STARTED">Not started</option><option value="PENDING">Pending</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option></Select>
        <Input aria-label="From date" type="date" value={f.from} onChange={up("from")} /><Input aria-label="To date" type="date" value={f.to} onChange={up("to")} />
        <Select aria-label="Data scope" value={scope} onChange={(e) => setScope(e.target.value as "PRODUCTION")}><option value="PRODUCTION">Production</option><option value="TEST">Test</option><option value="ALL">All</option></Select>
      </div></Card>
      {list.isLoading ? <Skeleton className="h-64 w-full" /> : list.error ? <ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} /> : !rows.length ? (
        <EmptyState title={list.data?.length ? "No applications match these filters" : "No applications yet"} description={list.data?.length ? undefined : "Create an application for an existing student lead, online or offline."} action={list.data?.length ? undefined : <Button variant="primary" onClick={() => setCreate(true)}><Plus className="h-4 w-4" />Create application</Button>} />
      ) : (
        <Card className="overflow-x-auto p-0"><table className="w-full min-w-[78rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-app-muted"><tr>
          {["Application no.", "Student", "Mobile", "Programme", "Method", "Counsellor", "Date", "Documents", "Eligibility", "Fee", "Status", "Actions"].map((h) => <th key={h} className="px-3 py-2 font-semibold">{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-app-border">{rows.map((a) => { const st = effectiveStatus(a); return (
            <tr key={a.id} className="hover:bg-slate-50/60">
              <td className="px-3 py-2 font-mono text-xs font-semibold"><Link className="hover:text-brand-orange" href={appHref(role, a.id)}>{a.reference_number ?? "—"}</Link></td>
              <td className="px-3"><Link className="font-semibold hover:text-brand-orange" href={`/${admin ? "admin" : "counsellor"}/leads/${a.lead_id}`}>{a.leads?.full_name}</Link>{a.leads?.is_synthetic && <Badge tone="orange" className="ml-1.5">TEST</Badge>}</td>
              <td className="px-3 text-xs">{a.leads?.mobile ? formatPhone(a.leads.mobile) : "—"}</td><td className="px-3 text-xs">{a.programme ?? "—"}</td>
              <td className="px-3"><Badge tone={a.method === "ONLINE" ? "info" : "neutral"}>{a.method === "ONLINE" ? "Online" : a.method === "OFFLINE" ? "Offline" : "Manual"}</Badge></td>
              <td className="px-3 text-xs">{nameOf(dir, a.leads?.assigned_to ?? null)}</td><td className="px-3 text-xs text-app-muted">{fmtDateTime(a.submitted_at ?? a.created_at)}</td>
              <td className="px-3">{vb(a.document_status)}</td><td className="px-3">{vb(a.eligibility_status)}</td><td className="px-3">{vb(a.fee_status)}</td>
              <td className="px-3"><Badge tone={statusTone(st)} dot>{APP_STATUS_LABEL[st] ?? st}</Badge>{st === "DRAFT" && <span className="ml-1 text-[10px] text-app-muted">{a.completion_pct}%</span>}</td>
              <td className="px-3"><Actions a={a} role={role} /></td></tr>); })}</tbody></table></Card>
      )}
      <CreateApplicationDialog open={create} onOpenChange={setCreate} role={role} />
    </div>
  );
}
