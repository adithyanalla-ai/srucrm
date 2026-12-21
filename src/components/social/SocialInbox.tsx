"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Camera, Facebook, FileText, Inbox, Instagram, MessageSquare, PanelRight, Plug, Search, Send, StickyNote } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useDirectory, nameOf } from "@/hooks/useData";
import { api } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badges";
import { Button, Card, ErrorState, Input, PageHeader, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { LeadId } from "@/components/ui/LeadId";
import { Sheet } from "@/components/ui/overlay";
import { inboxMode, useContainerWidth } from "@/hooks/useContainerWidth";
import { cn, fmtDateTimeY, relativeTime } from "@/lib/utils";
import { FILTERS, STAFF_STATUSES, STATUS_LABEL, fmtDuration, personName, useSocialAction, useSocialConversations, useSocialMessages, useSocialNotes, useSocialTemplates, windowState, type SocialConversation, type SocialFilter, type SocialMessage, type SocialNote, type SocialStatus } from "@/hooks/useSocial";
import { AssignDialog, ConvertDialog, LinkDialog, TemplatesDialog } from "./SocialDialogs";

const TONE: Record<SocialStatus, "info" | "warn" | "ok" | "neutral" | "orange" | "danger" | "purple"> = { NEW_ENQUIRY: "orange", AWAITING_RESPONSE: "warn", IN_CONVERSATION: "info", AWAITING_STUDENT_DETAILS: "purple", QUALIFIED: "ok", CONVERTED_TO_LEAD: "ok", NOT_INTERESTED: "neutral", SPAM: "danger", CLOSED: "neutral" };
const PlatformIcon = ({ p, className }: { p: string; className?: string }) => (p === "INSTAGRAM" ? <Instagram className={cn("h-3.5 w-3.5 text-[#C13584]", className)} aria-label="Instagram" /> : <Facebook className={cn("h-3.5 w-3.5 text-[#1877F2]", className)} aria-label="Facebook" />);

export function SocialInbox({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const sp = useSearchParams(); const router = useRouter(); const base = role === "ADMIN" ? "/admin" : "/counsellor";
  const filter = ((FILTERS.map((f) => f[0]) as string[]).includes(sp.get("filter") ?? "") ? sp.get("filter") : "all") as SocialFilter; const sel = sp.get("c");
  const [search, setSearch] = useState(""); const [tpl, setTpl] = useState(false); const [drawer, setDrawer] = useState(false);
  const [wsRef, width] = useContainerWidth<HTMLDivElement>(); const mode = width ? inboxMode(width) : "medium";
  const me = useQuery({ queryKey: ["me-id"], staleTime: Infinity, queryFn: async () => (await supabaseBrowser().auth.getUser()).data.user?.id ?? null });
  const list = useSocialConversations(role, me.data ?? null, filter, search);
  const cur = list.data?.find((c) => c.id === sel) ?? null;
  const go = (p: Record<string, string | null>) => { const q = new URLSearchParams(sp.toString()); for (const [k, v] of Object.entries(p)) { if (v) q.set(k, v); else q.delete(k); } router.replace(`${base}/social-inbox${q.toString() ? `?${q}` : ""}`, { scroll: false }); };
  const pristine = filter === "all" && !search.trim(); const noConversations = !list.isLoading && !list.error && !list.data?.length && pristine;
  // arrangement is chosen from the workspace's OWN width (after the sidebar, at any zoom), so the message pane can never be squeezed
  const showList = mode !== "narrow" || !cur; const showThread = mode !== "narrow" || !!cur; const showInline = mode === "wide" && !!cur;
  const cols = mode === "narrow" ? "minmax(0,1fr)" : mode === "wide" ? (showInline ? "19rem minmax(0,1fr) 21rem" : "19rem minmax(0,1fr)") : "17rem minmax(0,1fr)";
  return (
    <div className="space-y-4">
      {!(mode === "narrow" && cur) && <PageHeader title="Social Inbox" description="Instagram and Facebook Messenger enquiries from the official SRU accounts. A message is not a lead until staff convert it or link it to an existing lead." actions={role === "ADMIN" ? <Button onClick={() => setTpl(true)}><FileText className="h-4 w-4" />Reply templates</Button> : undefined} />}
      {!noConversations && !(mode === "narrow" && cur) && <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Conversation filters">
        {FILTERS.filter((f) => role === "ADMIN" || !["unassigned", "mine"].includes(f[0])).map(([k, label]) => <button key={k} role="tab" aria-selected={filter === k} onClick={() => go({ filter: k === "all" ? null : k })} className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition", filter === k ? "border-brand-yellow bg-brand-yellow text-brand-charcoal" : "border-app-border bg-white text-slate-600 hover:border-brand-yellow")}>{label}</button>)}
      </div>}
      <div ref={wsRef} data-testid="social-workspace" data-mode={mode} className="grid gap-3" style={{ gridTemplateColumns: noConversations ? "minmax(0,1fr)" : cols, height: mode === "narrow" ? (cur ? "max(26rem, calc(100dvh - 8.5rem))" : "clamp(26rem, calc(100dvh - 17rem), 56rem)") : "clamp(32rem, calc(100dvh - 15rem), 60rem)" }}>
        {noConversations ? <EmptyWorkspace role={role} /> : <>
          {showList && <Card className="flex min-h-0 flex-col overflow-hidden p-0" data-testid="social-list-panel">
            <div className="relative shrink-0 border-b border-app-border p-2"><Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-app-muted" aria-hidden /><Input aria-label="Search conversations" placeholder="Search name, @username, mobile…" className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-testid="social-list">
              {list.isLoading ? <Skeleton className="m-3 h-40" /> : list.error ? <ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} /> : !list.data?.length ? <div className="p-6 text-center text-sm text-app-muted"><p className="font-semibold text-brand-charcoal">No conversations match</p><p className="mt-1">Try another filter or clear the search.</p><Button size="sm" className="mt-3" onClick={() => { setSearch(""); go({ filter: null }); }}>Clear filters</Button></div> :
                <ul className="divide-y divide-app-border">{list.data.map((c) => <li key={c.id}><button data-testid="social-row" onClick={() => go({ c: c.id })} className={cn("flex w-full min-w-0 items-start gap-2 p-3 text-left hover:bg-brand-cream/60", sel === c.id && "bg-brand-cream")}>
                  <span className="mt-1 shrink-0"><PlatformIcon p={c.platform} /></span>
                  <span className="min-w-0 flex-1"><span className="flex min-w-0 items-center gap-1.5"><span className={cn("truncate text-sm", c.unread_count ? "font-extrabold" : "font-semibold")}>{personName(c)}</span>{c.is_test && <Badge tone="gold">Test</Badge>}</span>
                    {c.participant_username && <span className="block truncate text-[11px] text-app-muted">@{c.participant_username}</span>}
                    <span className="block truncate text-xs text-app-muted">{c.last_message_preview ?? ""}</span>
                    <span className="mt-1 block"><Badge tone={TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge></span></span>
                  <span className="shrink-0 text-right text-[11px] text-app-muted">{c.last_message_at ? relativeTime(c.last_message_at) : ""}{c.unread_count > 0 && <span className="mt-1 block rounded-full bg-brand-yellow px-1.5 font-bold text-brand-charcoal" aria-label={`${c.unread_count} unread`}>{c.unread_count}</span>}</span>
                </button></li>)}</ul>}
            </div>
          </Card>}
          {showThread && (cur ? <Thread key={cur.id} c={cur} role={role} me={me.data ?? null} narrow={mode === "narrow"} drawerButton={!showInline} onBack={() => go({ c: null })} onDetails={() => setDrawer(true)} />
            : <Card className="flex min-h-0 flex-col items-center justify-center gap-2 p-6 text-center" data-testid="social-select"><span className="flex h-14 w-14 items-center justify-center rounded-full bg-brand-cream text-[#B45309]"><MessageSquare className="h-6 w-6" aria-hidden /></span>
              <p className="text-base font-bold">Select a conversation</p><p className="max-w-xs text-sm text-app-muted">{sel && !list.isLoading ? "That conversation is not available in this view." : "Choose a conversation on the left to read the messages, reply, and see the student’s details."}</p>
              {!!list.data?.some((c) => c.unread_count > 0) && <Badge tone="orange">{list.data!.filter((c) => c.unread_count > 0).length} with unread messages</Badge>}</Card>)}
          {showInline && cur && <Card className="min-h-0 overflow-y-auto p-3" data-testid="social-details"><Details key={cur.id} c={cur} role={role} base={base} /></Card>}
        </>}
      </div>
      {cur && !showInline && <Sheet open={drawer} onOpenChange={setDrawer} title="Student information" width="max-w-md"><div className="border-b border-app-border px-4 py-3 pr-12 text-sm font-bold">Student information</div><div className="min-h-0 flex-1 overflow-y-auto p-4" data-testid="social-details"><Details key={cur.id} c={cur} role={role} base={base} /></div></Sheet>}
      {tpl && <TemplatesDialog open onOpenChange={setTpl} />}
    </div>
  );
}

/** Whole-workspace empty state. An unconfigured integration is explained differently from an inbox that is simply waiting for its first message. */
function EmptyWorkspace({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const status = useQuery({ queryKey: ["integrations"], enabled: role === "ADMIN", retry: false, queryFn: () => api<any>("/api/integrations/status", "GET") });
  const present = status.data?.present ?? {}; const ready = (p: string) => !!present[p]?.length && present[p].every((v: { set: boolean }) => v.set);
  const configured = ready("META_INSTAGRAM") || ready("META_FACEBOOK"); const unknown = role === "ADMIN" && status.isLoading;
  const state = role === "COUNSELLOR" ? "assigned" : unknown ? "loading" : configured ? "waiting" : "unconfigured";
  const copy = {
    unconfigured: { icon: Plug, title: "Connect your Instagram and Facebook accounts", text: "The Social Inbox shows direct messages sent to the official SRU Instagram and Facebook Page. Connect the accounts in Integrations to start receiving enquiries here." },
    waiting: { icon: Inbox, title: "No messages yet", text: "Your accounts are configured. New Instagram and Facebook conversations appear here the moment a student writes to you." },
    assigned: { icon: Inbox, title: "No conversations assigned to you", text: "When an administrator assigns an Instagram or Facebook conversation to you, it appears here." },
    loading: { icon: Inbox, title: "Checking your integrations…", text: "" },
  }[state];
  return (
    <Card className="col-span-full flex min-h-0 flex-col items-center justify-center gap-3 p-8 text-center" data-testid="social-empty" data-state={state}>
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-brand-cream text-[#B45309]"><copy.icon className="h-7 w-7" aria-hidden /></span>
      <h2 className="text-lg font-bold">{copy.title}</h2>{copy.text && <p className="max-w-md text-sm text-app-muted">{copy.text}</p>}
      {role === "ADMIN" && state === "unconfigured" && <Link href="/admin/integrations" className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-yellow px-4 text-sm font-semibold text-brand-charcoal shadow-sm hover:brightness-110"><Plug className="h-4 w-4" />Connect accounts</Link>}
      {role === "ADMIN" && state === "waiting" && <Link href="/admin/integrations" className="text-sm font-semibold text-brand-accent hover:underline">View integration status</Link>}
    </Card>
  );
}

function Attachment({ m, a }: { m: SocialMessage; a: SocialMessage["attachments"][number] }) {
  const src = `/api/social/attachment?m=${m.id}&i=${a.idx}`;
  // eslint-disable-next-line @next/next/no-img-element
  if (a.kind === "image" || a.kind === "sticker") return <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={a.name || "Image from the student"} className="mt-1 max-h-56 rounded-lg" loading="lazy" /></a>;
  if (a.kind === "video") return <video src={src} controls preload="none" className="mt-1 max-h-56 rounded-lg" />;
  if (a.kind === "audio") return <audio src={src} controls preload="none" className="mt-1 w-full" />;
  return <a href={src} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 rounded-md border border-app-border bg-white px-2 py-1 text-xs font-semibold text-brand-accent"><Camera className="h-3 w-3" />{a.name || a.kind.replace("_", " ")}</a>;
}

function Thread({ c, role, me, narrow, drawerButton, onBack, onDetails }: { c: SocialConversation; role: "ADMIN" | "COUNSELLOR"; me: string | null; narrow: boolean; drawerButton: boolean; onBack: () => void; onDetails: () => void }) {
  const msgs = useSocialMessages(c.id); const notes = useSocialNotes(c.id); const act = useSocialAction(); const dir = useDirectory(); const { toast } = useToast();
  const tpls = useSocialTemplates(); const [text, setText] = useState(""); const [mode, setMode] = useState<"reply" | "note">("reply"); const [sending, setSending] = useState(false); const [lang, setLang] = useState<"en" | "te" | "hi">("en");
  const end = useRef<HTMLDivElement>(null); const w = windowState(c.last_inbound_at);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs.data?.length, notes.data?.length]);
  useEffect(() => { if (c.unread_count > 0 && (role === "ADMIN" || c.assigned_to === me)) act.mutate({ action: "mark_read", conversation_id: c.id }); }, [c.id, c.unread_count]); // eslint-disable-line react-hooks/exhaustive-deps
  const canAct = role === "ADMIN" || c.assigned_to === me;
  const merged = useMemo(() => [...(msgs.data ?? []).map((m) => ({ t: m.created_at, m, n: null as SocialNote | null })), ...(notes.data ?? []).map((n) => ({ t: n.created_at, n, m: null as SocialMessage | null }))].sort((a, b) => a.t.localeCompare(b.t)), [msgs.data, notes.data]);
  const submit = async () => {
    const v = text.trim(); if (!v) return; setSending(true);
    try { if (mode === "note") await act.mutateAsync({ action: "add_note", conversation_id: c.id, body: v }); else { await api("/api/social/send", "POST", { conversation_id: c.id, text: v }); act.mutate({ action: "mark_read", conversation_id: c.id }); } setText(""); }
    catch (e) { toast("error", (e as Error).message); } finally { setSending(false); msgs.refetch(); }
  };
  return (
    <Card className="flex min-h-0 min-w-0 flex-col overflow-hidden p-0" data-testid="social-thread">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-app-border p-3">
        <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">{narrow && <button className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100" onClick={onBack} aria-label="Back to conversations"><ArrowLeft className="h-4 w-4" /></button>}<PlatformIcon p={c.platform} className="h-4 w-4 shrink-0" />
          <div className="min-w-0"><p className="truncate text-sm font-bold">{personName(c)}</p><p className="truncate text-[11px] text-app-muted">{c.participant_username ? `@${c.participant_username} · ` : ""}{c.platform === "INSTAGRAM" ? "Instagram" : "Facebook"} · {c.assigned_to ? `with ${nameOf(dir.data, c.assigned_to)}` : "unassigned"}</p></div></div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {c.status === "CONVERTED_TO_LEAD" ? <Badge tone="ok">{STATUS_LABEL[c.status]}</Badge> : <Select aria-label="Conversation status" className="h-8 w-44 max-w-full text-xs" value={c.status} disabled={!canAct} onChange={(e) => act.mutate({ action: "set_status", conversation_id: c.id, status: e.target.value })}>{STAFF_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</Select>}
          {drawerButton && <Button size="sm" onClick={onDetails}><PanelRight className="h-4 w-4" />Student info</Button>}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overflow-x-hidden bg-app-bg p-3" data-testid="social-messages">
        {msgs.isLoading ? <Skeleton className="h-32" /> : msgs.error ? <ErrorState message={(msgs.error as Error).message} onRetry={() => msgs.refetch()} /> : !merged.length ? <p className="p-6 text-center text-sm text-app-muted">No messages yet.</p> :
          merged.map((x) => x.n ? <div key={x.n.id} className="mx-auto max-w-[90%] rounded-lg border border-dashed border-brand-yellow bg-brand-cream/70 px-3 py-1.5 text-xs" data-testid="social-note"><p className="flex items-center gap-1 font-semibold text-[#92400E]"><StickyNote className="h-3 w-3" />Internal note · {nameOf(dir.data, x.n.author_id)}</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{x.n.body}</p><p className="mt-0.5 text-[10px] text-app-muted">{fmtDateTimeY(x.n.created_at)}</p></div> :
            x.m ? <div key={x.m.id} className={cn("flex", x.m.direction === "OUTBOUND" ? "justify-end" : "justify-start")}><div className={cn("min-w-0 max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm [overflow-wrap:anywhere]", x.m.direction === "OUTBOUND" ? "bg-brand-cream" : "bg-white", x.m.status === "FAILED" && "ring-1 ring-danger")} data-testid="social-bubble">
              {x.m.body && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{x.m.body}</p>}{!x.m.body && !x.m.attachments?.length && <p className="text-app-muted">[{x.m.kind}]</p>}
              {x.m.attachments?.map((a) => <Attachment key={a.idx} m={x.m!} a={a} />)}
              <p className="mt-0.5 text-[10px] text-app-muted">{fmtDateTimeY(x.m.created_at)}{x.m.direction === "OUTBOUND" ? ` · ${x.m.status.toLowerCase()}${x.m.sent_by ? ` · ${nameOf(dir.data, x.m.sent_by)}` : x.m.is_echo ? " · sent from the app" : ""}` : ""}</p>{x.m.error && <p className="text-[11px] text-danger">{x.m.error}</p>}</div></div> : null)}
        <div ref={end} />
      </div>
      <div className="shrink-0 space-y-2 border-t border-app-border p-3">
        {!canAct ? <p className="text-xs text-app-muted">This conversation is not assigned to you.</p> : <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-app-border" role="tablist">{(["reply", "note"] as const).map((k) => <button key={k} role="tab" aria-selected={mode === k} className={cn("px-3 py-1 font-semibold", mode === k ? "bg-brand-yellow text-brand-charcoal" : "bg-white text-slate-600")} onClick={() => setMode(k)}>{k === "reply" ? "Reply" : "Internal note"}</button>)}</div>
            {mode === "reply" && <><span data-testid="window-badge"><Badge tone={c.is_test ? "gold" : w.open ? "ok" : "warn"}>{c.is_test ? "Test conversation — sending disabled" : w.open ? `Reply window open · ${fmtDuration(w.left / 1000)} left` : "Messaging window closed"}</Badge></span>
              <Select aria-label="Template language" className="h-8 w-24 text-xs" value={lang} onChange={(e) => setLang(e.target.value as typeof lang)}><option value="en">English</option><option value="te">తెలుగు</option><option value="hi">हिन्दी</option></Select>
              <Select aria-label="Insert a saved reply" className="h-8 w-40 max-w-full text-xs" value="" onChange={(e) => { const t = tpls.data?.find((x) => x.id === e.target.value); if (t) setText(t.body.replace("{{name}}", c.participant_name?.split(" ")[0] ?? "")); }}><option value="">Saved replies…</option>{tpls.data?.filter((t) => t.is_active && t.language === lang).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</Select></>}
          </div>
          {mode === "reply" && !w.open && !c.is_test && <p className="text-xs text-warn">Meta only allows replies within its messaging window after the student’s last message. You can still add internal notes.</p>}
          <div className="flex items-end gap-2"><Textarea className="min-w-0 flex-1" rows={2} aria-label={mode === "reply" ? "Reply" : "Internal note"} placeholder={mode === "reply" ? "Write a reply — sent only when you press Send" : "Visible to staff only"} value={text} maxLength={mode === "reply" ? 1000 : 2000} onChange={(e) => setText(e.target.value)} />
            <Button variant="primary" loading={sending} disabled={!text.trim() || (mode === "reply" && (!w.open || c.is_test))} onClick={submit}><Send className="h-4 w-4" />{mode === "reply" ? "Send" : "Add"}</Button></div></>}
      </div>
    </Card>
  );
}

function Details({ c, role, base }: { c: SocialConversation; role: "ADMIN" | "COUNSELLOR"; base: string }) {
  const act = useSocialAction(); const dir = useDirectory(); const { toast } = useToast();
  const [f, setF] = useState({ full_name: c.contact_name ?? c.participant_name ?? "", mobile: c.contact_mobile ?? "", email: c.contact_email ?? "", programme: c.contact_programme ?? "", qualification: c.contact_qualification ?? "", city: c.contact_city ?? "", state: c.contact_state ?? "" });
  const [dlg, setDlg] = useState<null | "convert" | "link" | "assign">(null); const [fu, setFu] = useState(c.follow_up_at ? c.follow_up_at.slice(0, 16) : ""); const dirty = JSON.stringify(f) !== JSON.stringify({ full_name: c.contact_name ?? c.participant_name ?? "", mobile: c.contact_mobile ?? "", email: c.contact_email ?? "", programme: c.contact_programme ?? "", qualification: c.contact_qualification ?? "", city: c.contact_city ?? "", state: c.contact_state ?? "" });
  const canAct = role === "ADMIN" || !!c.assigned_to; const linked = !!c.lead_id;
  const F = (k: keyof typeof f, label: string, type = "text") => <label className="block text-xs font-semibold text-slate-600">{label}<Input type={type} className="mt-0.5 h-8 text-sm font-normal" value={f[k]} disabled={!canAct} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  const save = () => act.mutate({ action: "update_contact", conversation_id: c.id, contact: Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim())) }, { onSuccess: () => toast("success", "Details saved") });
  const sched = () => fu && act.mutate({ action: "set_followup", conversation_id: c.id, at: new Date(fu).toISOString() }, { onSuccess: () => toast("success", "Follow-up scheduled") });
  return (
    <div className="space-y-3">
      <div><p className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">Student</p><p className="break-words text-sm font-bold">{personName(c)}</p><p className="break-all text-xs text-app-muted">{c.participant_username ? `@${c.participant_username} · ` : ""}{c.platform === "INSTAGRAM" ? "Instagram" : "Facebook Messenger"}</p></div>
      <div className="rounded-lg bg-slate-50 p-2 text-xs"><p><span className="text-app-muted">Lead:</span> {c.leads ? <><LeadId code={c.leads.lead_code} className="mx-1" /><Link className="font-semibold text-brand-accent" href={`${base}/leads/${c.leads.id}`}>{c.leads.full_name}</Link></> : <span className="font-semibold">Not a lead yet</span>}</p>
        <p><span className="text-app-muted">Counsellor:</span> {nameOf(dir.data, c.assigned_to) ?? "Unassigned"}</p><p><span className="text-app-muted">First reply:</span> {fmtDuration(c.first_response_seconds)}</p></div>
      <div className="space-y-2">{F("full_name", "Name")}{F("mobile", "Mobile (collect in chat)", "tel")}{F("email", "Email", "email")}{F("programme", "Programme")}{F("qualification", "Qualification")}<div className="grid grid-cols-2 gap-2">{F("city", "City")}{F("state", "State")}</div>
        {canAct && <Button size="sm" disabled={!dirty} loading={act.isPending && act.variables?.action === "update_contact"} onClick={save}>Save details</Button>}</div>
      {canAct && <div className="space-y-1"><label className="block text-xs font-semibold text-slate-600">Next follow-up<Input type="datetime-local" className="mt-0.5 h-8 text-sm font-normal" value={fu} onChange={(e) => setFu(e.target.value)} /></label><Button size="sm" disabled={!fu} onClick={sched}>Schedule follow-up</Button></div>}
      {canAct && !linked && <div className="flex flex-wrap gap-2 border-t border-app-border pt-3"><Button variant="primary" size="sm" onClick={() => setDlg("convert")}>Create lead</Button><Button size="sm" onClick={() => setDlg("link")}>Link existing lead</Button></div>}
      {role === "ADMIN" && <Button size="sm" onClick={() => setDlg("assign")}>{c.assigned_to ? "Reassign counsellor" : "Assign counsellor"}</Button>}
      {dlg === "convert" && <ConvertDialog c={c} role={role} initial={f} onClose={() => setDlg(null)} />}{dlg === "link" && <LinkDialog c={c} onClose={() => setDlg(null)} />}{dlg === "assign" && <AssignDialog c={c} onClose={() => setDlg(null)} />}
    </div>
  );
}
