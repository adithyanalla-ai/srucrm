"use client";
import { LeadId } from "@/components/ui/LeadId";
import Link from "next/link";
import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useDirectory, nameOf } from "@/hooks/useData";
import { OutcomeBadge } from "@/components/ui/badges";
import { Button, Card, EmptyState, PageHeader, Select, Skeleton } from "@/components/ui/primitives";
import { OUTCOMES } from "@/lib/constants";
import { duration, fmtDateTimeY } from "@/lib/utils";
import { useScope } from "@/hooks/useScope";

export function CallsView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const [page, setPage] = useState(0); const [outcome, setOutcome] = useState(""); const [who, setWho] = useState(""); const { data: dir } = useDirectory(); const { scope, flag } = useScope();
  const q = useQuery({ queryKey: ["calls", scope, page, outcome, who], placeholderData: keepPreviousData, queryFn: async () => {
    let b: any = supabaseBrowser().from("call_logs").select(`*, leads${flag === null ? "" : "!inner"}(id, full_name, lead_code, is_synthetic)`, { count: "exact" }).order("called_at", { ascending: false }).range(page * 50, page * 50 + 49);
    if (flag !== null) b = b.eq("leads.is_synthetic", flag);
    if (outcome) b = b.eq("outcome", outcome); if (who) b = b.eq("counsellor_id", who);
    const r = await b; if (r.error) throw new Error(r.error.message); return { rows: r.data as any[], total: r.count ?? 0 }; } });
  const L = `/${role === "ADMIN" ? "admin" : "counsellor"}/leads`;
  return (
    <div className="space-y-4">
      <PageHeader title="Call History" description="Every logged call attempt, newest first." actions={<div className="flex gap-2"><Select aria-label="Outcome" value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(0); }}><option value="">All outcomes</option>{OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>{role === "ADMIN" && <Select aria-label="Counsellor" value={who} onChange={(e) => { setWho(e.target.value); setPage(0); }}><option value="">All counsellors</option>{(dir ?? []).filter((d) => d.role === "COUNSELLOR").map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}</Select>}</div>} />
      <Card className="overflow-hidden p-0">{q.isLoading ? <Skeleton className="m-3 h-48" /> : !q.data?.rows.length ? <EmptyState title="No calls logged" /> : <>
        <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-sm"><thead className="bg-slate-50 text-left text-[11px] uppercase text-app-muted"><tr>{["When", "Lead ID", "Student", "Outcome", "Counsellor", "Duration", "Notes"].map((h) => <th key={h} className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-app-border">{q.data.rows.map((c) => <tr key={c.id}><td className="whitespace-nowrap px-3 py-2 text-xs">{fmtDateTimeY(c.called_at)}</td><td className="px-3"><LeadId code={c.leads?.lead_code} /></td><td className="px-3"><Link className="font-semibold hover:text-brand-accent" href={`${L}/${c.lead_id}`}>{c.leads?.full_name ?? "—"}</Link></td><td className="px-3"><OutcomeBadge outcome={c.outcome} /></td><td className="px-3 text-xs">{nameOf(dir, c.counsellor_id) ?? c.source}</td><td className="px-3 text-xs">{c.duration_seconds ? duration(c.duration_seconds) : "—"}</td><td className="max-w-xs truncate px-3 text-xs text-app-muted" title={c.notes ?? ""}>{c.notes ?? ""}</td></tr>)}</tbody></table></div>
        <div className="flex items-center justify-between border-t border-app-border px-3 py-2 text-xs text-app-muted"><span>{q.data.total} calls</span><div className="flex gap-2"><Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button size="sm" disabled={(page + 1) * 50 >= q.data.total} onClick={() => setPage(page + 1)}>Next</Button></div></div></>}</Card>
    </div>
  );
}
