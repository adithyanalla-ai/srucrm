"use client";
import { LeadId } from "@/components/ui/LeadId";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badges";
import { Button, Card, EmptyState, PageHeader, Skeleton, Textarea } from "@/components/ui/primitives";
import { cn, fmtDateTimeY, relativeTime, waHref } from "@/lib/utils";
import { useScope } from "@/hooks/useScope";

export function InboxView({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const [sel, setSel] = useState<string | null>(null); const [text, setText] = useState(""); const [sending, setSending] = useState(false);
  const { scope, flag } = useScope(); const inv = useInvalidateCrm(); const { toast } = useToast(); const end = useRef<HTMLDivElement>(null);
  const convs = useQuery({ queryKey: ["wa", "conversations", scope], queryFn: async () => (unwrap(await supabaseBrowser().from("whatsapp_conversations").select("*, leads(id, full_name, lead_code, assigned_to, is_synthetic)").order("last_message_at", { ascending: false, nullsFirst: false }).limit(200)) as any[]).filter((c) => flag === null || !c.leads || c.leads.is_synthetic === flag) });
  const msgs = useQuery({ queryKey: ["wa", "messages", sel], enabled: !!sel, queryFn: async () => unwrap(await supabaseBrowser().from("whatsapp_messages").select("*").eq("conversation_id", sel!).order("created_at").limit(500)) as any[] });
  const cur = convs.data?.find((c) => c.id === sel);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs.data?.length]);
  useEffect(() => { if (sel && cur?.unread_count) api("/api/whatsapp/read", "POST", { conversation_id: sel }).then(() => convs.refetch()).catch(() => {}); }, [sel, cur?.unread_count]); // eslint-disable-line
  const inWindow = cur?.last_inbound_at && Date.now() - new Date(cur.last_inbound_at).getTime() < 24 * 3_600_000;
  const send = async () => { setSending(true); try { await api("/api/whatsapp/send", "POST", { conversation_id: sel, text: text.trim() }); setText(""); inv(); msgs.refetch(); convs.refetch(); } catch (e) { toast("error", (e as Error).message); } finally { setSending(false); } };
  const L = `/${role === "ADMIN" ? "admin" : "counsellor"}/leads`;
  return (
    <div className="space-y-4">
      <PageHeader title="WhatsApp Inbox" description="Messages received on the official WhatsApp Business number. Nothing here is scraped from personal WhatsApp accounts." />
      <div className="grid gap-3 lg:grid-cols-3">
        <Card className={cn("max-h-[70vh] overflow-y-auto p-0", sel && "hidden lg:block")}>
          {convs.isLoading ? <Skeleton className="m-3 h-40" /> : !convs.data?.length ? <EmptyState title="No conversations" description="Once the WhatsApp Business webhook is configured on the Integrations page, inbound messages appear here." /> : <ul className="divide-y divide-app-border">{convs.data.map((c) => <li key={c.id}><button onClick={() => setSel(c.id)} className={cn("flex w-full items-start justify-between gap-2 p-3 text-left hover:bg-brand-cream/60", sel === c.id && "bg-brand-cream")}><span className="min-w-0"><span className="block truncate text-sm font-semibold">{c.leads?.full_name ?? c.profile_name ?? `+${c.wa_id}`}</span>{c.leads?.lead_code && <LeadId code={c.leads.lead_code} className="mb-0.5" />}<span className="block truncate text-xs text-app-muted">{c.last_message_preview ?? ""}</span></span><span className="shrink-0 text-right text-[11px] text-app-muted">{c.last_message_at ? relativeTime(c.last_message_at) : ""}{c.unread_count > 0 && <span className="mt-1 block rounded-full bg-brand-yellow px-1.5 text-white">{c.unread_count}</span>}</span></button></li>)}</ul>}
        </Card>
        <Card className={cn("flex max-h-[70vh] min-h-[24rem] flex-col p-0 lg:col-span-2", !sel && "hidden lg:flex")}>
          {!sel || !cur ? <div className="m-auto p-6 text-sm text-app-muted">Select a conversation</div> : <>
            <div className="flex items-center justify-between border-b border-app-border p-3"><div><button className="mr-2 text-xs font-semibold text-brand-accent lg:hidden" onClick={() => setSel(null)}>← Back</button>{cur.leads ? <><LeadId code={cur.leads.lead_code} className="mr-2" /><Link className="text-sm font-bold hover:text-brand-accent" href={`${L}/${cur.leads.id}`}>{cur.leads.full_name}</Link></> : <span className="text-sm font-bold">+{cur.wa_id}</span>}</div><a className="text-xs font-semibold text-[#128C7E]" target="_blank" rel="noreferrer" href={waHref(cur.wa_id)}>Open in WhatsApp ↗</a></div>
            <div className="flex-1 space-y-2 overflow-y-auto bg-app-bg p-3">{msgs.isLoading ? <Skeleton className="h-32" /> : msgs.data?.map((m) => <div key={m.id} className={cn("flex", m.direction === "OUTBOUND" ? "justify-end" : "justify-start")}><div className={cn("max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm", m.direction === "OUTBOUND" ? "bg-brand-cream" : "bg-white")}><p className="whitespace-pre-wrap break-words">{m.body ?? `[${m.message_type}]`}</p><p className="mt-0.5 text-[10px] text-app-muted">{fmtDateTimeY(m.created_at)}{m.direction === "OUTBOUND" ? ` · ${m.status.toLowerCase()}` : ""}{m.error ? ` · ${m.error}` : ""}</p></div></div>)}<div ref={end} /></div>
            <div className="border-t border-app-border p-3">{!inWindow ? <p className="text-xs text-warn"><Badge tone="warn">24-hour window closed</Badge> Free-form replies are not allowed by WhatsApp. Use an approved template from the WhatsApp Business manager, or contact the student by phone.</p> : <div className="flex gap-2"><Textarea rows={2} aria-label="Reply" value={text} onChange={(e) => setText(e.target.value)} maxLength={1500} /><Button variant="primary" loading={sending} disabled={!text.trim()} onClick={send}>Send</Button></div>}</div>
          </>}
        </Card>
      </div>
    </div>
  );
}
