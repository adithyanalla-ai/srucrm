"use client";
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { Button, Card, PageHeader, Skeleton } from "@/components/ui/primitives";
import { Tabs } from "@/components/ui/tabs";
import { FOLLOW_UP_TYPE_MAP } from "@/lib/constants";
import { addDaysYmd, cn, fmtTime, istStart, istYmd } from "@/lib/utils";
import { useScope, withScope } from "@/hooks/useScope";

type Mode = "day" | "week" | "month";
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dow = (ymd: string) => (new Date(`${ymd}T12:00:00+05:30`).getUTCDay() + 6) % 7;
const label = (ymd: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...o }).format(new Date(`${ymd}T12:00:00+05:30`));

export function CalendarView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const [mode, setMode] = useState<Mode>("week"); const [anchor, setAnchor] = useState(istYmd());
  let start = anchor, days = 1;
  if (mode === "week") { start = addDaysYmd(anchor, -dow(anchor)); days = 7; }
  if (mode === "month") { const first = `${anchor.slice(0, 8)}01`; start = addDaysYmd(first, -dow(first)); const next = new Date(`${anchor.slice(0, 7)}-01T12:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1); const nm = next.toISOString().slice(0, 10); days = Math.ceil((new Date(`${nm}T12:00:00Z`).getTime() - new Date(`${start}T12:00:00Z`).getTime()) / 86_400_000 / 7) * 7; }
  const end = addDaysYmd(start, days); const { scope } = useScope();
  const q = useQuery({ queryKey: ["calendar", scope, start, end], queryFn: async () => unwrap(await withScope(supabaseBrowser().from("follow_ups").select(`id, type, scheduled_at, status, lead_id, priority, leads${scope === "ALL" ? "" : "!inner"}(full_name, is_synthetic)`), scope, "leads.is_synthetic").eq("status", "PENDING").gte("scheduled_at", istStart(start).toISOString()).lt("scheduled_at", istStart(end).toISOString()).order("scheduled_at").limit(1000)) as any[] });
  const byDay = new Map<string, any[]>(); (q.data ?? []).forEach((f) => { const k = istYmd(f.scheduled_at); byDay.set(k, [...(byDay.get(k) ?? []), f]); });
  const step = (n: number) => setAnchor(mode === "month" ? (() => { const d = new Date(`${anchor.slice(0, 7)}-15T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); })() : addDaysYmd(anchor, n * (mode === "week" ? 7 : 1)));
  const L = `/${role === "ADMIN" ? "admin" : "counsellor"}/leads`; const today = istYmd();
  const cell = (d: string) => { const items = byDay.get(d) ?? []; return (
    <div key={d} className={cn("min-h-[5.5rem] rounded-lg border p-1.5", d === today ? "border-brand-yellow bg-brand-cream/60" : "border-app-border bg-white", mode === "month" && d.slice(0, 7) !== anchor.slice(0, 7) && "opacity-50")}>
      <div className="mb-1 flex items-center justify-between text-[11px] font-semibold text-app-muted"><span>{mode !== "day" ? label(d, { day: "numeric", ...(mode === "week" ? { weekday: "short" } : {}) }) : ""}</span>{items.length > 0 && <span className="rounded bg-brand-yellow px-1 text-white">{items.length}</span>}</div>
      <ul className="space-y-1">{items.slice(0, mode === "month" ? 3 : 50).map((f) => <li key={f.id}><Link href={`${L}/${f.lead_id}`} className="block truncate rounded bg-slate-100 px-1.5 py-0.5 text-[11px] hover:bg-brand-cream" title={`${f.leads?.full_name} — ${(FOLLOW_UP_TYPE_MAP as any)[f.type]}`}><b>{fmtTime(f.scheduled_at)}</b> {f.leads?.full_name}</Link></li>)}{mode === "month" && items.length > 3 && <li className="text-[10px] text-app-muted">+{items.length - 3} more</li>}</ul>
    </div>); };
  const list = Array.from({ length: days }, (_, i) => addDaysYmd(start, i));
  return (
    <div className="space-y-4">
      <PageHeader title="Calendar" description="Scheduled follow-ups, in Indian Standard Time." actions={<Tabs value={mode} onChange={setMode} tabs={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }]} />} />
      <div className="flex items-center justify-between"><div className="flex gap-1.5"><Button size="sm" aria-label="Previous" onClick={() => step(-1)}><ChevronLeft className="h-4 w-4" /></Button><Button size="sm" onClick={() => setAnchor(today)}>Today</Button><Button size="sm" aria-label="Next" onClick={() => step(1)}><ChevronRight className="h-4 w-4" /></Button></div><h2 className="text-sm font-bold">{mode === "month" ? label(anchor, { month: "long", year: "numeric" }) : mode === "week" ? `${label(start, { day: "numeric", month: "short" })} – ${label(addDaysYmd(start, 6), { day: "numeric", month: "short", year: "numeric" })}` : label(anchor, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</h2></div>
      {q.isLoading ? <Skeleton className="h-72 w-full" /> : mode === "day" ? (
        <Card className="p-3">{!(byDay.get(anchor)?.length) ? <p className="py-8 text-center text-sm text-app-muted">No follow-ups on this day.</p> : <ul className="divide-y divide-app-border">{byDay.get(anchor)!.map((f) => <li key={f.id}><Link href={`${L}/${f.lead_id}`} className="flex items-center gap-3 py-2.5"><span className="w-16 text-sm font-bold text-brand-accent">{fmtTime(f.scheduled_at)}</span><span className="text-sm font-semibold">{f.leads?.full_name}</span><span className="text-xs text-app-muted">{(FOLLOW_UP_TYPE_MAP as any)[f.type]}</span></Link></li>)}</ul>}</Card>
      ) : (
        <>
          <div className="hidden grid-cols-7 gap-1.5 text-center text-[11px] font-semibold uppercase text-app-muted md:grid">{DOW.map((d) => <div key={d}>{d}</div>)}</div>
          <div className="grid grid-cols-1 gap-1.5 md:grid-cols-7">{list.map(cell)}</div>
        </>
      )}
    </div>
  );
}
