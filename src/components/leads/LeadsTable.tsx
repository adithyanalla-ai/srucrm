"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Phone, MessageCircle, Plus, Search, SlidersHorizontal, Trash2, Upload, UserPlus, X } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useDirectory, nameOf } from "@/hooks/useData";
import { applyLeadFilters, filtersFromParams, paramsFromFilters, SORTABLE, SYSTEM_VIEWS, type LeadFilters } from "@/lib/leadQuery";
import { Button, Card, EmptyState, ErrorState, Input, Select, Skeleton } from "@/components/ui/primitives";
import { PriorityBadge, SourceBadge, StageBadge } from "@/components/ui/badges";
import { AssignDialog, StageSelect } from "./Dialogs";
import { DeleteLeadsDialog } from "./DeleteLeadsDialog";
import { ManualLeadDialog } from "./ManualLeadDialog";
import { INDIAN_STATES, PROGRAMMES, SOURCES, STAGES } from "@/lib/constants";
import type { Lead } from "@/lib/types";
import { cn, fmtDateTime, formatPhone, relativeTime, telHref, waHref } from "@/lib/utils";
import { useScope } from "@/hooks/useScope";

const COLS = "id, lead_code, full_name, mobile, programme, state, district, acquisition_source, acquisition_platform, campaign_name, assigned_to, stage, priority, last_contacted_at, next_follow_up_at, created_at, version, needs_review, application_status, is_synthetic";
type Row = Pick<Lead, "id" | "lead_code" | "full_name" | "mobile" | "programme" | "state" | "district" | "acquisition_source" | "acquisition_platform" | "campaign_name" | "assigned_to" | "stage" | "priority" | "last_contacted_at" | "next_follow_up_at" | "created_at" | "version" | "needs_review" | "is_synthetic">;

export function useLeadList(f: LeadFilters, base?: (q: any) => any) {
  const { scope, flag } = useScope();
  return useQuery({
    queryKey: ["leads", "list", scope, f],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const size = f.size ?? 25, page = f.page ?? 0;
      let q: any = supabaseBrowser().from("leads").select(COLS, { count: "exact" }).is("deleted_at", null);
      if (flag !== null) q = q.eq("is_synthetic", flag);   // production by default; test leads only when the scope says so
      if (base) q = base(q);
      q = applyLeadFilters(q, f).order(SORTABLE[f.sort ?? "created_at"] ?? "created_at", { ascending: f.dir === "asc", nullsFirst: false }).order("id").range(page * size, page * size + size - 1);
      const res = await q; if (res.error) throw new Error(res.error.message);
      return { rows: (res.data ?? []) as Row[], total: res.count ?? 0 };
    },
  });
}

export function LeadsTable({ role, base, fixed, hideAssignee }: { role: "ADMIN" | "COUNSELLOR"; base?: (q: any) => any; fixed?: Partial<LeadFilters>; hideAssignee?: boolean }) {
  const admin = role === "ADMIN"; const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  const f = useMemo(() => ({ ...filtersFromParams(new URLSearchParams(sp.toString())), ...fixed }), [sp, fixed]);
  const [qText, setQText] = useState(f.q ?? ""); const [showFilters, setShowFilters] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set()); const [delIds, setDelIds] = useState<string[] | null>(null); const [assignOpen, setAssignOpen] = useState(false); const [manual, setManual] = useState(false);
  const { scope } = useScope(); const { data: dir } = useDirectory(); const counsellors = (dir ?? []).filter((d) => d.role === "COUNSELLOR");
  const { data, isLoading, isFetching, error, refetch } = useLeadList(f, base);
  const base_ = `${path}`;
  const set = (patch: Partial<LeadFilters>) => { const next = { ...f, ...patch, page: patch.page ?? 0 }; for (const k of Object.keys(fixed ?? {})) delete (next as any)[k]; const p = paramsFromFilters(next); router.replace(`${base_}${p.size ? `?${p}` : ""}`); setSel(new Set()); };
  const sortBy = (col: string) => set({ sort: col, dir: f.sort === col && f.dir === "desc" ? "asc" : "desc", page: 0 });
  const rows = data?.rows ?? []; const total = data?.total ?? 0; const size = f.size ?? 25; const page = f.page ?? 0; const pages = Math.max(1, Math.ceil(total / size));
  const active = ["stage", "source", "platform", "programme", "state", "district", "counsellor", "campaign", "followUp", "milestone", "from", "to", "review"].filter((k) => (f as any)[k] && !(fixed as any)?.[k]);
  const detail = (id: string) => `/${admin ? "admin" : "counsellor"}/leads/${id}`;
  const allOnPage = rows.length > 0 && rows.every((r) => sel.has(r.id));

  const columns = useMemo<ColumnDef<Row>[]>(() => [
    ...(admin ? [{ id: "sel", header: () => <input aria-label="Select all on page" type="checkbox" className="h-4 w-4 accent-[#FFC914]" checked={allOnPage} onChange={(e) => setSel(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />, cell: ({ row }: any) => <input aria-label={`Select ${row.original.full_name}`} type="checkbox" className="h-4 w-4 accent-[#FFC914]" checked={sel.has(row.original.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => setSel((s) => { const n = new Set(s); if (e.target.checked) n.add(row.original.id); else n.delete(row.original.id); return n; })} /> } as ColumnDef<Row>] : []),
    { id: "lead_code", header: "Lead ID", cell: ({ row }) => <span className="font-mono text-xs text-app-muted">{row.original.lead_code}</span> },
    { id: "full_name", header: "Student", cell: ({ row }) => <div className="min-w-[10rem]"><Link href={detail(row.original.id)} className="font-semibold hover:text-brand-accent" onClick={(e) => e.stopPropagation()}>{row.original.full_name}</Link>{row.original.needs_review && <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold text-warn">Review</span>}{row.original.is_synthetic && <span className="ml-1.5 rounded bg-brand-cream px-1 py-0.5 text-[10px] font-bold text-brand-accent" title="Test lead: excluded from production figures; cannot be messaged">TEST</span>}<div className="text-xs text-app-muted">{formatPhone(row.original.mobile)}</div></div> },
    { id: "programme", header: "Programme", cell: ({ row }) => row.original.programme ?? <span className="text-app-muted">—</span> },
    { id: "state", header: "Location", cell: ({ row }) => <span className="text-xs">{[row.original.district, row.original.state].filter(Boolean).join(", ") || "—"}</span> },
    { id: "acquisition_source", header: "Source", cell: ({ row }) => <SourceBadge source={row.original.acquisition_source} platform={row.original.acquisition_platform} /> },
    { id: "campaign_name", header: "Campaign", cell: ({ row }) => <span className="block max-w-[10rem] truncate text-xs" title={row.original.campaign_name ?? ""}>{row.original.campaign_name ?? "—"}</span> },
    ...(!hideAssignee ? [{ id: "assigned_to", header: "Counsellor", enableSorting: false, cell: ({ row }: any) => row.original.assigned_to ? <span className="text-xs">{nameOf(dir, row.original.assigned_to)}</span> : <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-danger">Unassigned</span> } as ColumnDef<Row>] : []),
    { id: "stage", header: "Status", cell: ({ row }) => <StageSelect lead={row.original} admin={admin} compact /> },
    { id: "priority", header: "Priority", cell: ({ row }) => <PriorityBadge priority={row.original.priority} /> },
    { id: "last_contacted_at", header: "Last contact", cell: ({ row }) => <span className="text-xs text-app-muted" title={fmtDateTime(row.original.last_contacted_at)}>{row.original.last_contacted_at ? relativeTime(row.original.last_contacted_at) : "Never"}</span> },
    { id: "next_follow_up_at", header: "Next follow-up", cell: ({ row }) => { const v = row.original.next_follow_up_at; const late = v && new Date(v) < new Date(); return <span className={cn("text-xs", late ? "font-semibold text-danger" : "text-app-muted")}>{v ? fmtDateTime(v) : "—"}</span>; } },
    { id: "created_at", header: "Created", cell: ({ row }) => <span className="text-xs text-app-muted" title={fmtDateTime(row.original.created_at)}>{relativeTime(row.original.created_at)}</span> },
    { id: "act", header: "", enableSorting: false, cell: ({ row }) => row.original.mobile || admin ? <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>{row.original.mobile && <><a aria-label={`Call ${row.original.full_name}`} href={telHref(row.original.mobile)} className="rounded-md p-1.5 text-success hover:bg-green-50"><Phone className="h-4 w-4" /></a><a aria-label={`WhatsApp ${row.original.full_name}`} target="_blank" rel="noreferrer" href={waHref(row.original.mobile)} className="rounded-md p-1.5 text-[#128C7E] hover:bg-green-50"><MessageCircle className="h-4 w-4" /></a></>}{admin && <button type="button" aria-label={`Delete lead ${row.original.full_name}`} title="Delete lead" onClick={() => setDelIds([row.original.id])} className="rounded-md p-1.5 text-danger hover:bg-red-50"><Trash2 className="h-4 w-4" /></button>}</div> : null },
  ], [admin, dir, sel, rows, allOnPage, hideAssignee]); // eslint-disable-line react-hooks/exhaustive-deps
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel(), manualPagination: true, manualSorting: true, getRowId: (r) => r.id });

  const exportHref = `/api/export/leads?${paramsFromFilters({ ...f, page: 0 })}&scope=${scope}`;
  return (
    <div className="space-y-3">
      {!fixed?.view && <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Saved views">
        {SYSTEM_VIEWS.filter((v) => admin || !["unassigned"].includes(v.key)).map((v) => {
          const on = v.key === "all" ? !f.view && !f.stage && !f.counsellor && !f.followUp : (v.filters.view && f.view === v.filters.view) || (v.filters.stage && f.stage === v.filters.stage && !f.view) || (v.filters.counsellor && f.counsellor === v.filters.counsellor) || (v.filters.followUp && f.followUp === v.filters.followUp);
          return <button key={v.key} role="tab" aria-selected={!!on} onClick={() => set({ view: undefined, stage: undefined, counsellor: undefined, followUp: undefined, ...v.filters })} className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition", on ? "border-brand-yellow bg-brand-cream text-brand-accent" : "border-app-border bg-white text-app-muted hover:bg-slate-50")}>{v.label}</button>;
        })}
      </div>}
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-2">
          <form className="relative min-w-[min(14rem,100%)] flex-1" onSubmit={(e) => { e.preventDefault(); set({ q: qText || undefined }); }}>
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-app-muted" />
            <Input aria-label="Search leads" className="pl-8" placeholder="Search name, mobile or lead ID" value={qText} onChange={(e) => setQText(e.target.value)} />
          </form>
          <Button onClick={() => setShowFilters((s) => !s)} aria-expanded={showFilters}><SlidersHorizontal className="h-4 w-4" />Filters{active.length ? ` (${active.length})` : ""}</Button>
          {admin && <Button variant="primary" onClick={() => setManual(true)}><Plus className="h-4 w-4" />Add lead</Button>}
          {admin && <Link href="/admin/import-export" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-brand-yellow bg-brand-cream px-3 text-sm font-semibold text-brand-accent hover:bg-brand-cream"><Upload className="h-4 w-4" />Import leads</Link>}
          {admin && <a href={exportHref} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 text-sm font-semibold hover:bg-slate-50"><Download className="h-4 w-4" />Export</a>}
        </div>
        {showFilters && (
          <div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-2.5 border-t border-app-border pt-3">
            <Select aria-label="Status" value={f.stage ?? ""} onChange={(e) => set({ stage: e.target.value || undefined })}><option value="">All statuses</option>{STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select>
            <Select aria-label="Source" value={f.source ?? ""} onChange={(e) => set({ source: e.target.value || undefined })}><option value="">All sources</option>{SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select>
            <Select aria-label="Programme" value={f.programme ?? ""} onChange={(e) => set({ programme: e.target.value || undefined })}><option value="">All programmes</option>{PROGRAMMES.map((p) => <option key={p}>{p}</option>)}</Select>
            <Select aria-label="State" value={f.state ?? ""} onChange={(e) => set({ state: e.target.value || undefined })}><option value="">All states</option>{INDIAN_STATES.map((p) => <option key={p}>{p}</option>)}</Select>
            {admin && <Select aria-label="Counsellor" value={f.counsellor ?? ""} onChange={(e) => set({ counsellor: e.target.value || undefined })}><option value="">All counsellors</option><option value="unassigned">Unassigned</option>{counsellors.map((c) => <option key={c.id} value={c.id}>{c.full_name}</option>)}</Select>}
            <Select aria-label="Follow-up" value={f.followUp ?? ""} onChange={(e) => set({ followUp: (e.target.value || undefined) as any })}><option value="">Any follow-up</option><option value="due_today">Due today</option><option value="overdue">Overdue</option><option value="scheduled">Scheduled</option><option value="none">None scheduled</option></Select>
            <Input aria-label="Created from" type="date" value={f.from?.slice(0, 10) ?? ""} onChange={(e) => set({ from: e.target.value ? `${e.target.value}T00:00:00+05:30` : undefined })} />
            <Input aria-label="Created to" type="date" value={f.to?.slice(0, 10) ?? ""} onChange={(e) => set({ to: e.target.value ? `${e.target.value}T23:59:59+05:30` : undefined })} />
            <Input aria-label="District" placeholder="District" defaultValue={f.district ?? ""} onBlur={(e) => set({ district: e.target.value || undefined })} />
            <Input aria-label="Campaign" placeholder="Campaign" defaultValue={f.campaign ?? ""} onBlur={(e) => set({ campaign: e.target.value || undefined })} />
            <Button className="col-span-2 md:col-auto" onClick={() => { setQText(""); router.replace(base_); }}><X className="h-4 w-4" />Clear all</Button>
          </div>
        )}
        {admin && sel.size > 0 && (
          <div className="mt-3 flex items-center justify-between rounded-lg bg-brand-cream px-3 py-2 text-sm"><span className="font-semibold">{sel.size} selected</span><div className="flex gap-2"><Button size="sm" onClick={() => setSel(new Set())}>Clear</Button><Button size="sm" variant="primary" onClick={() => setAssignOpen(true)}><UserPlus className="h-4 w-4" />Assign / distribute</Button><Button size="sm" className="border-danger text-danger hover:bg-red-50" onClick={() => setDelIds([...sel])}><Trash2 className="h-4 w-4" />Delete selected</Button></div></div>
        )}
      </Card>

      <Card className="overflow-hidden p-0">
        {error ? <div className="p-4"><ErrorState message={(error as Error).message} onRetry={() => refetch()} /></div> : isLoading ? <div className="space-y-2 p-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div> : !rows.length ? (
          <EmptyState title="No leads match" description={active.length || f.q ? "Try removing a filter or searching differently." : "New leads from Meta, the website, WhatsApp, imports and manual entry appear here automatically."} />
        ) : (
          <>
            {/* desktop table */}
            <div className={cn("hidden overflow-x-auto md:block", isFetching && "opacity-70 transition-opacity")}>
              <table className="w-full min-w-[64rem] text-left text-sm">
                <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-app-muted">
                  {table.getHeaderGroups().map((hg) => <tr key={hg.id}>{hg.headers.map((h) => { const sortable = SORTABLE[h.column.id] && h.column.columnDef.enableSorting !== false; const on = f.sort === h.column.id; return <th key={h.id} scope="col" aria-sort={on ? (f.dir === "asc" ? "ascending" : "descending") : undefined} className="whitespace-nowrap px-3 py-2.5 font-semibold">{h.isPlaceholder ? null : sortable ? <button className="inline-flex items-center gap-1 hover:text-brand-charcoal" onClick={() => sortBy(h.column.id)}>{flexRender(h.column.columnDef.header, h.getContext())}{on && (f.dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}</button> : flexRender(h.column.columnDef.header, h.getContext())}</th>; })}</tr>)}
                </thead>
                <tbody className="divide-y divide-app-border">
                  {table.getRowModel().rows.map((r) => <tr key={r.id} className="cursor-pointer hover:bg-brand-cream/60" onClick={() => router.push(detail(r.original.id))}>{r.getVisibleCells().map((c) => <td key={c.id} className="px-3 py-2 align-middle">{flexRender(c.column.columnDef.cell, c.getContext())}</td>)}</tr>)}
                </tbody>
              </table>
            </div>
            {/* mobile cards */}
            <ul className="divide-y divide-app-border md:hidden">
              {rows.map((r) => (
                <li key={r.id} className="space-y-2 p-3">
                  <div className="flex items-start justify-between gap-2"><Link href={detail(r.id)} className="min-w-0"><div className="truncate font-semibold">{r.full_name}</div><div className="text-xs text-app-muted">{r.programme ?? "Programme not set"} · {[r.district, r.state].filter(Boolean).join(", ") || "—"}</div></Link><PriorityBadge priority={r.priority} /></div>
                  <div className="flex flex-wrap items-center gap-1.5"><StageBadge stage={r.stage} /><SourceBadge source={r.acquisition_source} platform={r.acquisition_platform} />{r.next_follow_up_at && <span className={cn("text-[11px]", new Date(r.next_follow_up_at) < new Date() ? "font-semibold text-danger" : "text-app-muted")}>Follow-up {fmtDateTime(r.next_follow_up_at)}</span>}</div>
                  {r.mobile && <div className="grid grid-cols-2 gap-2"><a href={telHref(r.mobile)} className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-success text-sm font-semibold text-white"><Phone className="h-4 w-4" />Call</a><a href={waHref(r.mobile)} target="_blank" rel="noreferrer" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-[#128C7E] text-sm font-semibold text-white"><MessageCircle className="h-4 w-4" />WhatsApp</a></div>}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-app-border px-3 py-2.5 text-xs text-app-muted">
              <span>{total.toLocaleString("en-IN")} lead{total === 1 ? "" : "s"} · page {page + 1} of {pages}</span>
              <div className="flex items-center gap-2">
                <Select aria-label="Rows per page" className="h-8 w-20 text-xs" value={size} onChange={(e) => set({ size: Number(e.target.value) })}>{[25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}</Select>
                <Button size="sm" disabled={page === 0} onClick={() => set({ page: page - 1 })} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></Button>
                <Button size="sm" disabled={page + 1 >= pages} onClick={() => set({ page: page + 1 })} aria-label="Next page"><ChevronRight className="h-4 w-4" /></Button>
              </div>
            </div>
          </>
        )}
      </Card>
      {admin && delIds && <DeleteLeadsDialog open onOpenChange={(o) => !o && setDelIds(null)} leadIds={delIds} onDone={() => setSel((s0) => { const n = new Set(s0); delIds.forEach((i) => n.delete(i)); return n; })} />}
      {admin && <AssignDialog open={assignOpen} onOpenChange={setAssignOpen} leadIds={[...sel]} onDone={() => setSel(new Set())} />}
      {admin && <ManualLeadDialog open={manual} onOpenChange={setManual} admin />}
    </div>
  );
}
