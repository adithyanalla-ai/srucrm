"use client";
import { LeadId } from "@/components/ui/LeadId";
import { useState } from "react";
import Link from "next/link";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory, nameOf } from "@/hooks/useData";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge, PriorityBadge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { Tabs } from "@/components/ui/tabs";
import { RescheduleDialog } from "@/components/leads/LeadDetail";
import { FOLLOW_UP_TYPE_MAP } from "@/lib/constants";
import { addDaysYmd, cn, fmtDateTimeY, istStart, istYmd, telHref, waHref } from "@/lib/utils";
import type { FollowUp } from "@/lib/types";
import { useScope } from "@/hooks/useScope";

type Tab = "overdue" | "today" | "upcoming" | "completed";
export function FollowUpsView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const sp = useSearchParams(); const router = useRouter(); const path = usePathname();
  const tab = (["overdue", "today", "upcoming", "completed"].includes(sp.get("tab") ?? "") ? sp.get("tab") : "today") as Tab;
  const [resch, setResch] = useState<FollowUp | null>(null); const { data: dir } = useDirectory(); const inv = useInvalidateCrm(); const { toast } = useToast(); const { scope, flag } = useScope();
  const q = useQuery({
    queryKey: ["follow-ups", "list", scope, tab],
    queryFn: async () => {
      const today = istYmd(); const s = istStart(today).toISOString(); const e = istStart(addDaysYmd(today, 1)).toISOString(); const now = new Date().toISOString();
      let b: any = supabaseBrowser().from("follow_ups").select(`*, leads${flag === null ? "" : "!inner"}(id, full_name, lead_code, mobile, programme, stage, assigned_to, is_synthetic)`);
      if (flag !== null) b = b.eq("leads.is_synthetic", flag);
      if (tab === "overdue") b = b.eq("status", "PENDING").lt("scheduled_at", now).order("scheduled_at");
      else if (tab === "today") b = b.eq("status", "PENDING").gte("scheduled_at", s).lt("scheduled_at", e).order("scheduled_at");
      else if (tab === "upcoming") b = b.eq("status", "PENDING").gte("scheduled_at", e).order("scheduled_at");
      else b = b.eq("status", "COMPLETED").order("completed_at", { ascending: false });
      return unwrap(await b.limit(200)) as FollowUp[];
    },
  });
  const act = async (f: FollowUp, body: object, ok: string) => { try { await api(`/api/follow-ups/${f.id}`, "POST", body); inv(); toast("success", ok); setResch(null); } catch (e) { toast("error", (e as Error).message); } };
  const L = `/${admin ? "admin" : "counsellor"}/leads`;
  return (
    <div className="space-y-4">
      <PageHeader title="Follow-ups" description="Times are shown in Indian Standard Time. Reminders are created automatically before and after each due time." />
      <Tabs value={tab} onChange={(v) => router.replace(`${path}?tab=${v}`)} tabs={[{ value: "overdue", label: "Overdue" }, { value: "today", label: "Today" }, { value: "upcoming", label: "Upcoming" }, { value: "completed", label: "Completed" }]} />
      {q.isLoading ? <Skeleton className="h-48 w-full" /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : !q.data?.length ? <EmptyState title={tab === "overdue" ? "Nothing overdue" : `No ${tab} follow-ups`} description={tab === "overdue" ? "Every scheduled follow-up is on time." : undefined} /> : (
        <div className="space-y-2">{q.data.map((f) => {
          const late = f.status === "PENDING" && new Date(f.scheduled_at) < new Date(); const l = f.leads;
          return (
            <Card key={f.id} className={cn("p-3", late && "border-red-200")}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0"><LeadId code={l?.lead_code} className="mr-2" /><Link href={`${L}/${f.lead_id}`} className="font-semibold hover:text-brand-accent">{l?.full_name ?? "Lead"}</Link><span className="ml-2 text-xs text-app-muted">{l?.programme}</span>
                  <p className="mt-0.5 text-xs text-app-muted"><span className={late ? "font-semibold text-danger" : ""}>{fmtDateTimeY(f.scheduled_at)}</span> · {FOLLOW_UP_TYPE_MAP[f.type]}{admin ? ` · ${nameOf(dir, f.counsellor_id) ?? "Unassigned"}` : ""}{f.reschedule_count ? ` · rescheduled ${f.reschedule_count}×` : ""}</p>
                  {f.notes && <p className="mt-1 text-sm">{f.notes}</p>}</div>
                <div className="flex flex-wrap items-center gap-1.5"><PriorityBadge priority={f.priority} />{late && <Badge tone="danger">Overdue</Badge>}
                  {l?.mobile && <><a href={telHref(l.mobile)} className="rounded-lg bg-success px-2.5 py-1.5 text-xs font-semibold text-white">Call</a><a href={waHref(l.mobile)} target="_blank" rel="noreferrer" className="rounded-lg bg-[#128C7E] px-2.5 py-1.5 text-xs font-semibold text-white">WhatsApp</a></>}
                  {f.status === "PENDING" && <><Button size="sm" variant="primary" onClick={() => act(f, { action: "complete" }, "Follow-up completed")}>Complete</Button><Button size="sm" onClick={() => setResch(f)}>Reschedule</Button></>}</div>
              </div>
            </Card>);
        })}</div>)}
      {resch && <RescheduleDialog fu={resch} onClose={() => setResch(null)} onSubmit={(at, reason) => act(resch, { action: "reschedule", scheduled_at: new Date(`${at}:00+05:30`).toISOString(), reason }, "Follow-up rescheduled")} />}
    </div>
  );
}
