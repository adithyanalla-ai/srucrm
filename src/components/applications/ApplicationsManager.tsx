"use client";
import { BLANK_FORM_URL } from "@/lib/applications/template";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Ban, Download, Eye, FileDown, Pencil, Plus, Search, ShieldCheck, SlidersHorizontal, Trash2, Upload, X } from "lucide-react";
import { Badge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { nameOf, useDirectory } from "@/hooks/useData";
import { useScope } from "@/hooks/useScope";
import { cn } from "@/lib/utils";
import { appHref, effectiveStatus, useApplicationList, useApplicationStats, type AppRow } from "@/hooks/useApplications";
import { APP_STATUS_LABEL } from "@/lib/applications/template";
import { PROGRAMMES } from "@/lib/constants";
import { fmtDateTime, formatPhone } from "@/lib/utils";
import { CreateApplicationDialog } from "./CreateApplicationDialog";
import { UploadCompletedDialog } from "./UploadCompletedDialog";
import { statusTone } from "./ApplicationDetail";
import { RemoveApplicationDialog } from "./RemoveApplicationDialog";
import { LeadDeletionRequests } from "./LeadDeletionRequests";
import { ActionLink } from "@/components/ui/ActionLink";

const V = { NOT_STARTED: ["—", "neutral"], PENDING: ["Pending", "warn"], VERIFIED: ["Verified", "ok"], REJECTED: ["Rejected", "danger"] } as const;

const SUBMITTED_STATES = ["SUBMITTED", "FORM_RECEIVED", "DOCUMENTS_PENDING", "UNDER_REVIEW", "APPROVED", "REJECTED"];
/** Client-side hint only: the database decides what is really allowed and explains it in the confirmation dialog. */
export const removalKind = (a: Pick<AppRow, "app_status" | "submitted_at">, admin: boolean): "DELETE" | "CANCEL" | null => {
  const st = effectiveStatus(a); if (st === "WITHDRAWN") return null;
  const submitted = !!a.submitted_at || SUBMITTED_STATES.includes(st);
  return submitted ? (admin ? "CANCEL" : null) : "DELETE";
};

function Actions({ a, role, onRemove }: { a: AppRow; role: "ADMIN" | "COUNSELLOR"; onRemove: (a: AppRow) => void }) {
  const href = appHref(role, a.id); const st = effectiveStatus(a); const admin = role === "ADMIN";
  const submitted = !!a.submitted_at || SUBMITTED_STATES.includes(st);
  const terminal = ["APPROVED", "REJECTED", "WITHDRAWN"].includes(st);
  const rm = removalKind(a, admin);
  const cls = "inline-flex h-8 w-8 items-center justify-center rounded-md text-app-muted hover:bg-slate-100 hover:text-brand-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-yellow";
  const L = ({ to, label, children }: { to: string; label: string; children: React.ReactNode }) => <Link href={to} className={cls} aria-label={label}>{children}</Link>;
  return (
    <div className="flex items-center justify-end gap-0.5">
      <L to={href} label={`View application ${a.reference_number ?? ""}`.trim()}><Eye className="h-4 w-4" /></L>
      {a.method === "ONLINE" && st === "DRAFT" && <L to={href} label="Edit draft"><Pencil className="h-4 w-4" /></L>}
      {a.method === "OFFLINE" && !terminal && <L to={`${href}#documents`} label="Upload completed form"><Upload className="h-4 w-4" /></L>}
      {admin && submitted && !terminal && <L to={href} label="Verify application"><ShieldCheck className="h-4 w-4" /></L>}
      {a.method && <a className={cls} href={`/api/applications/${a.id}/pdf`} aria-label="Download application PDF"><FileDown className="h-4 w-4" /></a>}
      {rm && <button type="button" className={cn(cls, "hover:bg-red-50 hover:text-danger")} aria-label={rm === "CANCEL" ? "Cancel application" : "Delete application"} data-testid={`remove-${a.id}`} onClick={() => onRemove(a)}>{rm === "CANCEL" ? <Ban className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}</button>}
    </div>
  );
}

const LeadId = ({ a, base }: { a: AppRow; base: string }) => a.leads
  ? <ActionLink href={`${base}/leads/${a.lead_id}`} className="cursor-pointer whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold hover:bg-brand-cream focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-yellow" data-testid="lead-id">{a.leads.lead_code}</ActionLink>
  : <span className="text-app-muted">—</span>;
const Checks = ({ a }: { a: AppRow }) => <div className="flex flex-wrap gap-1 text-[10px]" aria-label="Verification: documents, eligibility, fee">{([["Docs", a.document_status], ["Elig.", a.eligibility_status], ["Fee", a.fee_status]] as const).map(([k, v]) => <span key={k} title={`${k}: ${(V[v as keyof typeof V] ?? V.NOT_STARTED)[0]}`} className={cn("rounded px-1.5 py-0.5 font-semibold", v === "VERIFIED" ? "bg-green-50 text-ok" : v === "REJECTED" ? "bg-red-50 text-danger" : v === "PENDING" ? "bg-amber-50 text-warn" : "bg-slate-100 text-app-muted")}>{k}{v === "VERIFIED" ? " ✓" : v === "REJECTED" ? " ✕" : v === "PENDING" ? " …" : " –"}</span>)}</div>;

const EMPTY = { q: "", method: "", programme: "", counsellor: "", status: "", docs: "", from: "", to: "" };
const nIn = (v: number | undefined) => (v ?? 0).toLocaleString("en-IN");

/** One compact summary card: four headline numbers on top, five status counts underneath. */
function Summary({ s, loading }: { s: ReturnType<typeof useApplicationStats>["data"]; loading: boolean }) {
  const primary: [string, number | undefined, string][] = [["Total submitted", s?.total_submitted, ""], ["Online submitted", s?.online_submitted, ""], ["Offline received", s?.offline_received, ""], ["Drafts", s?.drafts, ""]];
  const secondary: [string, number | undefined, string][] = [["Awaiting offline form", s?.awaiting_offline, "text-[#B45309]"], ["Under review", s?.under_review, ""], ["Documents pending", s?.documents_pending, "text-[#B45309]"], ["Approved", s?.approved, "text-ok"], ["Rejected", s?.rejected, "text-danger"], ["Cancelled", s?.cancelled, ""]];
  return (
    <Card className="overflow-hidden p-0" aria-label="Application summary">
      <dl className="grid grid-cols-2 divide-x divide-y divide-app-border sm:grid-cols-4 sm:divide-y-0">
        {primary.map(([k, v]) => <div key={k} className="px-4 py-2.5"><dt className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">{k}</dt><dd className="text-2xl font-extrabold leading-tight tabular-nums">{loading ? "–" : nIn(v)}</dd></div>)}
      </dl>
      <dl className="grid grid-cols-2 gap-px border-t border-app-border bg-app-border sm:grid-cols-3 lg:grid-cols-6">
        {secondary.map(([k, v, c]) => <div key={k} className="flex items-baseline justify-between gap-2 bg-slate-50 px-4 py-2"><dt className="text-xs text-app-muted">{k}</dt><dd className={cn("text-base font-bold tabular-nums", c)}>{loading ? "–" : nIn(v)}</dd></div>)}
      </dl>
    </Card>
  );
}

export function ApplicationsManager({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const { scope, setScope } = useScope(); const { data: dir } = useDirectory();
  const list = useApplicationList(); const stats = useApplicationStats();
  const [create, setCreate] = useState(false); const [uploadOpen, setUploadOpen] = useState(false); const [more, setMore] = useState(false);
  const [f, setF] = useState(EMPTY); const [removing, setRemoving] = useState<AppRow | null>(null); const base = admin ? "/admin" : "/counsellor";
  const rows = useMemo(() => {
    const q = f.q.trim().toLowerCase(); const qd = q.replace(/\D/g, "");
    return (list.data ?? []).filter((a) => {
      if (q && !([a.leads?.full_name, a.reference_number, a.leads?.lead_code].some((x) => x?.toLowerCase().includes(q)) || (qd.length >= 3 && (a.leads?.mobile ?? "").includes(qd)))) return false;
      if (f.method && (a.method ?? "MANUAL") !== f.method) return false; if (f.programme && a.programme !== f.programme) return false;
      if (f.counsellor && a.leads?.assigned_to !== f.counsellor) return false; if (f.status && effectiveStatus(a) !== f.status) return false; if (f.docs && a.document_status !== f.docs) return false;
      const d = a.submitted_at ?? a.created_at; if (f.from && d < f.from) return false; if (f.to && d > `${f.to}T23:59:59`) return false; return true;
    });
  }, [list.data, f]);
  const counsellors = (dir ?? []).filter((u) => u.role === "COUNSELLOR");
  const up = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const extra = [f.counsellor, f.docs, f.from, f.to].filter(Boolean).length; const active = Object.entries(f).filter(([, v]) => v).length;
  const sel = "h-9 w-full";
  return (
    <div className="space-y-3">
      <PageHeader title="Applications" description="Manage online and offline admission applications." actions={<>
        <Button onClick={() => setUploadOpen(true)}><Upload className="h-4 w-4" />Upload completed application</Button>
        <a className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border bg-white px-3.5 text-sm font-semibold hover:bg-slate-50" href={BLANK_FORM_URL}><Download className="h-4 w-4" />Download blank form</a>
        <Button variant="primary" onClick={() => setCreate(true)}><Plus className="h-4 w-4" />Create application</Button></>} />
      <Summary s={stats.data} loading={stats.isLoading} />
      <LeadDeletionRequests admin={admin} />
      <Card className="p-3">
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-[minmax(14rem,1.6fr)_repeat(3,minmax(9.5rem,1fr))_auto]">
          <div className="relative col-span-2 md:col-span-4 xl:col-span-1"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-app-muted" /><Input className="h-9 pl-9" aria-label="Search applications by name, mobile, Lead ID or application number" placeholder="Search name, mobile, Lead ID or application no." value={f.q} onChange={up("q")} /></div>
          <Select aria-label="Method" className={sel} value={f.method} onChange={up("method")}><option value="">All methods</option><option value="ONLINE">Online</option><option value="OFFLINE">Offline</option><option value="MANUAL">Manual tracking</option></Select>
          <Select aria-label="Status" className={sel} value={f.status} onChange={up("status")}><option value="">All statuses</option>{Object.entries(APP_STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
          <Select aria-label="Programme" className={sel} value={f.programme} onChange={up("programme")}><option value="">All programmes</option>{PROGRAMMES.map((p) => <option key={p}>{p}</option>)}</Select>
          <div className="flex gap-2"><Button className="h-9 flex-1 xl:flex-none" onClick={() => setMore(!more)} aria-expanded={more}><SlidersHorizontal className="h-4 w-4" />More filters{extra ? ` (${extra})` : ""}</Button>
            {active > 0 && <Button className="h-9" variant="ghost" onClick={() => setF(EMPTY)} aria-label="Clear all filters"><X className="h-4 w-4" />Clear</Button>}</div>
        </div>
        {more && (
          <div className="mt-2 grid grid-cols-2 gap-2 border-t border-app-border pt-2 md:grid-cols-4">
            {admin && <Select aria-label="Counsellor" className={sel} value={f.counsellor} onChange={up("counsellor")}><option value="">All counsellors</option>{counsellors.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</Select>}
            <Select aria-label="Document verification" className={sel} value={f.docs} onChange={up("docs")}><option value="">Any document state</option><option value="NOT_STARTED">Not started</option><option value="PENDING">Pending</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option></Select>
            <label className="flex items-center gap-2 text-xs text-app-muted">From<Input className="h-9" type="date" aria-label="From date" value={f.from} onChange={up("from")} /></label>
            <label className="flex items-center gap-2 text-xs text-app-muted">To<Input className="h-9" type="date" aria-label="To date" value={f.to} onChange={up("to")} /></label>
            <Select aria-label="Data scope" className={cn(sel, "md:hidden")} value={scope} onChange={(e) => setScope(e.target.value as "PRODUCTION")}><option value="PRODUCTION">Production data</option><option value="TEST">Test data</option><option value="ALL">All data</option></Select>
          </div>)}
      </Card>
      {list.isLoading ? <Skeleton className="h-48 w-full" /> : list.error ? <ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} /> : !rows.length ? (
        list.data?.length
          ? <EmptyState title="No applications match these filters" description="Try clearing a filter or searching for something else." action={<Button onClick={() => setF(EMPTY)}>Clear filters</Button>} />
          : <EmptyState title="No applications yet" description="Create an online application or upload a completed offline application to get started."
              action={<div className="flex flex-wrap justify-center gap-2"><Button variant="primary" onClick={() => setCreate(true)}><Plus className="h-4 w-4" />Create application</Button><a className="inline-flex h-9 items-center gap-2 rounded-lg border border-app-border bg-white px-3.5 text-sm font-semibold hover:bg-slate-50" href={BLANK_FORM_URL}><Download className="h-4 w-4" />Download blank form</a></div>} />
      ) : (
        <>
        <Card className="hidden p-0 xl:block" data-testid="applications-table"><table className="w-full table-fixed text-sm"><colgroup><col className="w-[7.5rem]" /><col /><col className="w-[10.5rem]" /><col className="w-[8.5rem]" /><col className="w-[8.5rem]" /><col className="w-[7rem]" /><col className="w-[10rem]" /></colgroup>
          <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-app-muted"><tr>
            {["Lead ID", "Student", "Application", "Programme", "Status", "Checks", "Actions"].map((h) => <th key={h} className={cn("px-2.5 py-2 font-semibold", h === "Actions" && "text-right")}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-app-border">{rows.map((a) => { const st = effectiveStatus(a); return (
            <tr key={a.id} className="align-top hover:bg-slate-50/60" data-testid="application-row">
              <td className="px-2.5 py-2"><LeadId a={a} base={base} /></td>
              <td className="px-2.5 py-2"><Link className="block truncate font-semibold hover:text-brand-accent" href={`${base}/leads/${a.lead_id}`}>{a.leads?.full_name}</Link><span className="block truncate text-xs text-app-muted">{a.leads?.mobile ? formatPhone(a.leads.mobile) : "—"}</span>{a.leads?.is_synthetic && <Badge tone="orange">TEST</Badge>}</td>
              <td className="px-2.5 py-2"><Link className="block truncate font-mono text-[11px] text-app-muted hover:text-brand-accent" href={appHref(role, a.id)}>{a.reference_number ?? "—"}</Link><Badge tone={a.method === "ONLINE" ? "info" : "neutral"}>{a.method === "ONLINE" ? "Online" : a.method === "OFFLINE" ? "Offline" : "Manual"}</Badge></td>
              <td className="px-2.5 py-2 text-xs"><span className="block truncate font-medium">{a.programme ?? "—"}</span><span className="block truncate text-app-muted">{nameOf(dir, a.leads?.assigned_to ?? null)}</span></td>
              <td className="px-2.5 py-2"><Badge tone={statusTone(st)} dot>{APP_STATUS_LABEL[st] ?? st}</Badge>{st === "DRAFT" && <span className="ml-1 text-[10px] text-app-muted">{a.completion_pct}%</span>}<span className="mt-0.5 block text-[11px] text-app-muted">{fmtDateTime(a.submitted_at ?? a.created_at)}</span></td>
              <td className="px-2.5 py-2"><Checks a={a} /></td>
              <td className="px-2 py-1.5"><Actions a={a} role={role} onRemove={setRemoving} /></td></tr>); })}</tbody></table></Card>
        <ul className="grid gap-2 md:grid-cols-2 xl:hidden" aria-label="Applications">{rows.map((a) => { const st = effectiveStatus(a); return (
          <li key={a.id} className="min-w-0"><Card className="min-w-0 space-y-2 p-3" data-testid="application-card">
            <div className="flex min-w-0 items-start justify-between gap-2"><div className="min-w-0"><LeadId a={a} base={base} /><Link className="mt-1 block truncate font-semibold" href={`${base}/leads/${a.lead_id}`}>{a.leads?.full_name}</Link></div><Badge tone={statusTone(st)} dot>{APP_STATUS_LABEL[st] ?? st}</Badge></div>
            <p className="break-all font-mono text-[11px] text-app-muted">{a.reference_number ?? "—"} · {a.method === "ONLINE" ? "Online" : a.method === "OFFLINE" ? "Offline" : "Manual"}</p>
            <p className="break-words text-xs text-app-muted">{a.programme ?? "—"} · {nameOf(dir, a.leads?.assigned_to ?? null)} · {fmtDateTime(a.submitted_at ?? a.created_at)}</p>
            <div className="flex flex-wrap items-center justify-between gap-2"><Checks a={a} /><Actions a={a} role={role} onRemove={setRemoving} /></div></Card></li>); })}</ul>
        </>
      )}
      {removing && <RemoveApplicationDialog appId={removing.id} open onOpenChange={(o) => !o && setRemoving(null)} />}
      <CreateApplicationDialog open={create} onOpenChange={setCreate} role={role} />
      <UploadCompletedDialog open={uploadOpen} onOpenChange={setUploadOpen} role={role} />
    </div>
  );
}
