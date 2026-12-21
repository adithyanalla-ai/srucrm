"use client";
import { LeadId } from "@/components/ui/LeadId";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { Button, Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { cn, relativeTime } from "@/lib/utils";
import type { Notification } from "@/lib/types";
import { useScope } from "@/hooks/useScope";

export function NotificationsView() {
  const inv = useInvalidateCrm(); const { scope, flag } = useScope();
  const q = useQuery({ queryKey: ["notifications", "list", scope], queryFn: async () => (unwrap(await supabaseBrowser().from("notifications").select("*, leads(is_synthetic, lead_code)").order("created_at", { ascending: false }).limit(200)) as (Notification & { leads?: { is_synthetic: boolean; lead_code?: string } | null })[]).filter((n) => flag === null || !n.lead_id || n.leads?.is_synthetic === flag) as Notification[] });
  const mark = async (ids: string[] | null) => { await api("/api/notifications/read", "POST", { ids }); q.refetch(); inv(); };
  const unread = q.data?.filter((n) => !n.is_read).length ?? 0;
  return (
    <div className="space-y-4">
      <PageHeader title="Notifications" description="Reminders persist here until you read them, even if you were offline." actions={<Button disabled={!unread} onClick={() => mark(null)}>Mark all read</Button>} />
      <Card className="p-0">{q.isLoading ? <Skeleton className="m-3 h-40" /> : !q.data?.length ? <EmptyState title="You're all caught up" /> : <ul className="divide-y divide-app-border">{q.data.map((n) => { const href = n.link ?? undefined; const body = <><span className="flex items-center gap-2"><span className={cn("h-2 w-2 shrink-0 rounded-full", n.is_read ? "bg-slate-300" : "bg-brand-yellow")} /><span className={cn("text-sm", !n.is_read && "font-semibold")}>{n.title}</span><LeadId code={(n as { leads?: { lead_code?: string } | null }).leads?.lead_code} /></span>{n.body && <span className="mt-0.5 block pl-4 text-xs text-app-muted">{n.body}</span>}<span className="block pl-4 text-[11px] text-app-muted">{relativeTime(n.created_at)}</span></>;
        return <li key={n.id} className={cn("flex items-start justify-between gap-2 p-3", !n.is_read && "bg-brand-cream/60")}>{href ? <Link href={href} onClick={() => !n.is_read && mark([n.id])} className="min-w-0 flex-1">{body}</Link> : <div className="min-w-0 flex-1">{body}</div>}{!n.is_read && <Button size="sm" onClick={() => mark([n.id])}>Mark read</Button>}</li>; })}</ul>}</Card>
    </div>
  );
}
