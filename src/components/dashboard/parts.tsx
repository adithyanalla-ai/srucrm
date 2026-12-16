"use client";
import { useState } from "react";
import Link from "next/link";
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Input, Select, Card, CardHeader, Skeleton, ErrorState } from "@/components/ui/primitives";
import { RANGE_OPTIONS, resolveRange, type RangeKey } from "@/lib/dates";
import { useRpc } from "@/hooks/useData";
import { SOURCE_COLORS, ANALYTICS_SOURCE_LABELS } from "@/lib/constants";
import { cn, istYmd, num, pct } from "@/lib/utils";

export function useRange(initial: RangeKey = "30d") {
  const [key, setKey] = useState<RangeKey>(initial); const [scope, setScope] = useState<"PRODUCTION" | "TEST" | "ALL">("PRODUCTION"); const [from, setFrom] = useState(istYmd()); const [to, setTo] = useState(istYmd());
  const r = resolveRange(key, { from, to });
  const ui = (
    <div className="flex flex-wrap items-center gap-2">
      <Select aria-label="Date range" className="h-9 w-48" value={key} onChange={(e) => setKey(e.target.value as RangeKey)}>{RANGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</Select>
      <Select aria-label="Lead scope" className={cn("h-9 w-44", scope !== "PRODUCTION" && "border-brand-orange bg-orange-50 font-semibold")} value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}>
        <option value="PRODUCTION">Production leads</option><option value="TEST">Test leads only</option><option value="ALL">All leads (incl. test)</option></Select>
      {key === "custom" && <><Input aria-label="From date" type="date" className="h-9 w-40" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /><Input aria-label="To date" type="date" className="h-9 w-40" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></>}
    </div>
  );
  return { ...r, key, scope, ui, args: { p_from: r.from, p_to: r.to, p_scope: scope } };
}

/** Maps the dashboard scope to the leads.is_synthetic filter value (null = no filter). */
export const scopeFlag = (scope: string): boolean | null => (scope === "TEST" ? true : scope === "ALL" ? null : false);

export function Stat({ label, value, sub, href, tone }: { label: string; value: React.ReactNode; sub?: string; href?: string; tone?: "red" | "orange" | "green" }) {
  const body = <><p className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">{label}</p><p className={cn("mt-1 text-2xl font-extrabold tabular-nums", tone === "red" && "text-danger", tone === "orange" && "text-brand-orange", tone === "green" && "text-success")}>{value}</p>{sub && <p className="mt-0.5 text-xs text-app-muted">{sub}</p>}</>;
  return href ? <Link href={href} className="block rounded-xl border border-app-border bg-white p-4 shadow-card transition hover:border-brand-orange hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-orange">{body}</Link> : <div className="rounded-xl border border-app-border bg-white p-4 shadow-card">{body}</div>;
}
export const StatGrid = ({ children }: { children: React.ReactNode }) => <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">{children}</div>;

const PALETTE = ["#F58220", "#C92026", "#FFB52E", "#2563EB", "#16A34A", "#7C3AED", "#0891B2"];
const NoData = () => <div className="flex h-56 items-center justify-center text-sm text-app-muted">No data for this period</div>;
const axis = { fontSize: 11, fill: "#667085" };

export function TrendChart({ data }: { data: { day: string; leads?: number; enquiries?: number }[] }) {
  if (!data?.length) return <NoData />;
  return <div className="h-60" role="img" aria-label="Lead trend over time"><ResponsiveContainer><LineChart data={data} margin={{ left: -16, right: 8, top: 8 }}><CartesianGrid stroke="#E5E7EB" vertical={false} /><XAxis dataKey="day" tick={axis} tickFormatter={(d: string) => d.slice(5)} /><YAxis allowDecimals={false} tick={axis} /><Tooltip /><Line type="monotone" dataKey="leads" name="New leads" stroke="#F58220" strokeWidth={2.5} dot={false} /></LineChart></ResponsiveContainer></div>;
}
export function SourceDonut({ data }: { data: { source: string; count: number }[] }) {
  if (!data?.length) return <NoData />;
  const rows = data.map((d) => ({ name: ANALYTICS_SOURCE_LABELS[d.source] ?? d.source, value: d.count, key: d.source }));
  return <div className="h-60" role="img" aria-label="Leads by source"><ResponsiveContainer><PieChart><Pie data={rows} dataKey="value" nameKey="name" innerRadius={55} outerRadius={85} paddingAngle={2}>{rows.map((r, i) => <Cell key={r.key} fill={SOURCE_COLORS[r.key] ?? PALETTE[i % PALETTE.length]} />)}</Pie><Tooltip /><Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} /></PieChart></ResponsiveContainer></div>;
}
export function BarList({ data, color = "#F58220", layout = "vertical", height = 240 }: { data: { name: string; count: number }[]; color?: string; layout?: "vertical" | "horizontal"; height?: number }) {
  if (!data?.length) return <NoData />;
  const rows = data.slice(0, 10);
  return <div style={{ height }} role="img" aria-label="Bar chart"><ResponsiveContainer><BarChart data={rows} layout={layout === "vertical" ? "vertical" : "horizontal"} margin={{ left: layout === "vertical" ? 24 : -16, right: 16 }}>
    <CartesianGrid stroke="#E5E7EB" horizontal={layout === "vertical" ? false : true} vertical={layout === "vertical"} />
    {layout === "vertical" ? <><XAxis type="number" allowDecimals={false} tick={axis} /><YAxis type="category" dataKey="name" width={110} tick={axis} /></> : <><XAxis dataKey="name" tick={axis} /><YAxis allowDecimals={false} tick={axis} /></>}
    <Tooltip /><Bar dataKey="count" name="Leads" fill={color} radius={4} /></BarChart></ResponsiveContainer></div>;
}
export function FunnelViz({ data }: { data: { stage: string; count: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.count));
  return <ol className="space-y-2" aria-label="Conversion funnel">{data.map((d, i) => <li key={d.stage}><div className="flex items-baseline justify-between text-xs"><span className="font-semibold">{d.stage}</span><span className="tabular-nums text-app-muted">{num(d.count)}{i > 0 && data[i - 1].count > 0 ? ` · ${pct(d.count, data[i - 1].count)} of previous` : ""}</span></div><div className="mt-1 h-6 rounded bg-slate-100"><div className="h-6 rounded bg-gradient-to-r from-brand-orange to-brand-red transition-all" style={{ width: `${Math.max(2, (d.count / max) * 100)}%`, opacity: 1 - i * 0.1 }} /></div></li>)}</ol>;
}

export function useCharts(args: { p_from: string; p_to: string; p_scope?: string }) { return useRpc<any>(["charts", args], "crm_chart_data", args); }
export function useStats(args: { p_from: string; p_to: string; p_scope?: string }) { return useRpc<any>(["stats", args], "crm_dashboard_stats", args); }
export function Section({ title, subtitle, children, action }: { title: string; subtitle?: string; children: React.ReactNode; action?: React.ReactNode }) { return <Card className="p-4"><CardHeader title={title} subtitle={subtitle} action={action} />{children}</Card>; }
export function QueryBoundary({ q, children, h = "h-40" }: { q: { isLoading: boolean; error: unknown; refetch: () => void }; children: React.ReactNode; h?: string }) {
  if (q.isLoading) return <Skeleton className={cn("w-full", h)} />; if (q.error) return <ErrorState message={(q.error as Error).message} onRetry={q.refetch} />; return <>{children}</>;
}
