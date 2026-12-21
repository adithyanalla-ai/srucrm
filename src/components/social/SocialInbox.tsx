"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Camera, Facebook, FileText, Instagram, MessageSquare, Search, Send, StickyNote } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useDirectory, nameOf } from "@/hooks/useData";
import { api } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, Input, PageHeader, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { LeadId } from "@/components/ui/LeadId";
import { cn, fmtDateTimeY, relativeTime } from "@/lib/utils";
import { FILTERS, STAFF_STATUSES, STATUS_LABEL, fmtDuration, personName, useSocialAction, useSocialConversations, useSocialMessages, useSocialNotes, useSocialTemplates, windowState, type SocialConversation, type SocialFilter, type SocialMessage, type SocialNote, type SocialStatus } from "@/hooks/useSocial";
import { AssignDialog, ConvertDialog, LinkDialog, TemplatesDialog } from "./SocialDialogs";

const TONE: Record<SocialStatus, "info" | "warn" | "ok" | "neutral" | "orange" | "danger" | "purple"> = { NEW_ENQUIRY: "orange", AWAITING_RESPONSE: "warn", IN_CONVERSATION: "info", AWAITING_STUDENT_DETAILS: "purple", QUALIFIED: "ok", CONVERTED_TO_LEAD: "ok", NOT_INTERESTED: "neutral", SPAM: "danger", CLOSED: "neutral" };
const PlatformIcon = ({ p, className }: { p: string; className?: string }) => (p === "INSTAGRAM" ? <Instagram className={cn("h-3.5 w-3.5 text-[#C13584]", className)} aria-label="Instagram" /> : <Facebook className={cn("h-3.5 w-3.5 text-[#1877F2]", className)} aria-label="Facebook" />);

export function SocialInbox({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const sp = useSearchParams(); const router = useRouter(); const base = role === "ADMIN" ? "/admin" : "/counsellor";
  const filter = ((FILTERS.map((f) => f[0]) as string[]).includes(sp.get("filter") ?? "") ? sp.get("filter") : "all") as SocialFilter; const sel = sp.get("c");
  const [search, setSearch] = useState(""); const [pane, setPane] = useState<"list" | "thread" | "details">(sel ? "thread" : "list"); const [tpl, setTpl] = useState(false);
  const me = useQuery({ queryKey: ["me-id"], staleTime: Infinity, queryFn: async () => (await supabaseBrowser().auth.getUser()).data.user?.id ?? null });
  const list = useSocialConversations(role, me.data ?? null, filter, search);
  const cur = list.data?.find((c) => c.id === sel) ?? null;
  const go = (p: Record<string, string | null>) => { const q = new URLSearchParams(sp.toString()); for (const [k, v] of Object.entries(p)) { if (v) q.set(k, v); else q.delete(k); } router.replace(`${base}/social-inbox${q.toString() ? `?${q}` : ""}`, { scroll: false }); };
  const total = list.data?.length ?? 0;
  return (
    <div className="space-y-4">
      <PageHeader title="Social Inbox" description="Instagram and Facebook Messenger enquiries received on the official SRU accounts. A message is not a lead until staff convert it or link it to an existing lead." actions={role === "ADMIN" ? <Button onClick={() => setTpl(true)}><FileText className="h-4 w-4" />Reply templates</Button> : undefined} />
      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Conversation filters">
        {FILTERS.filter((f) => role === "ADMIN" || !["unassigned", "mine"].includes(f[0])).map(([k, label]) => <button key={k} role="tab" aria-selected={filter === k} onClick={() => go({ filter: k === "all" ? null : k })} className={cn("rounded-full border px-3 py-1 text-xs font-semibold transition", filter === k ? "border-brand-yellow bg-brand-yellow text-brand-charcoal" : "border-app-border bg-white text-slate-600 hover:border-brand-yellow")}>{label}</button>)}
      </div>
      <div className="grid gap-3 lg:grid-cols-[19rem_minmax(0,1fr)_21rem]" data-testid="social-inbox">
        <Card className={cn("flex max-h-[75vh] min-h-[24rem] flex-col p-0", pane !== "list" && "hidden lg:flex")}>
          <div className="relative border-b border-app-border p-2"><Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-app-muted" aria-hidden /><Input aria-label="Search conversations" placeholder="Search name, @username, mobile…" className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto" data-testid="social-list">
            {list.isLoading ? <Skeleton className="m-3 h-40" /> : list.error ? <ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} /> : !total ? <EmptyState title="No conversations" description="New Instagram and Facebook messages appear here the moment they arrive." /> :
              <ul className="divide-y divide-app-border">{list.data!.map((c) => <li key={c.id}><button data-testid="social-row" onClick={() => { go({ c: c.id }); setPane("thread"); }} className={cn("flex w-full items-start gap-2 p-3 text-left hover:bg-brand-cream/60", sel === c.id && "bg-brand-cream")}>
                <span className="mt-1"><PlatformIcon p={c.platform} /></span>
                <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5"><span className={cn("truncate text-sm", c.unread_count ? "font-extrabold" : "font-semibold")}>{personName(c)}</span>{c.is_test && <Badge tone="gold">Test</Badge>}</span>
                  {c.participant_username && <span className="block truncate text-[11px] text-app-muted">@{c.participant_username}</span>}
                  <span className="block truncate text-xs text-app-muted">{c.last_message_preview ?? ""}</span>
                  <span className="mt-1 block"><Badge tone={TONE[c.status]}>{STATUS_LABEL[c.status]}</Badge></span></span>
                <span className="shrink-0 text-right text-[11px] text-app-muted">{c.last_message_at ? relativeTime(c.last_message_at) : ""}{c.unread_count > 0 && <span className="mt-1 block rounded-full bg-brand-yellow px-1.5 font-bold text-brand-charcoal" aria-label={`${c.unread_count} unread`}>{c.unread_count}</span>}</span>
              </button></li>)}</ul>}
          </div>
        </Card>
        {cur ? <Thread key={cur.id} c={cur} role={role} me={me.data ?? null} onBack={() => { go({ c: null }); setPane("list"); }} onDetails={() => setPane("details")} hidden={pane !== "thread"} />
          : <Card className={cn("flex min-h-[24rem] items-center justify-center p-6 text-sm text-app-muted", pane !== "thread" && "hidden lg:flex")}><span className="flex items-center gap-2"><MessageSquare className="h-4 w-4" />{sel && !list.isLoading ? "That conversation is not available in this view." : "Select a conversation"}</span></Card>}
        {cur ? <Details key={cur.id} c={cur} role={role} base={base} onBack={() => setPane("thread")} hidden={pane !== "details"} /> : <div className="hidden lg:block" />}
      </div>
      {tpl && <TemplatesDialog open onOpenChange={setTpl} />}
    </div>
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

function Thread({ c, role, me, onBack, onDetails, hidden }: { c: SocialConversation; role: "ADMIN" | "COUNSELLOR"; me: string | null; onBack: () => void; onDetails: () => void; hidden: boolean }) {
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
    <Card className={cn("flex max-h-[75vh] min-h-[28rem] flex-col p-0", hidden && "hidden lg:flex")} data-testid="social-thread">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-app-border p-3">
        <div className="flex min-w-0 items-center gap-2"><button className="rounded p-1 hover:bg-slate-100 lg:hidden" onClick={onBack} aria-label="Back to conversations"><ArrowLeft className="h-4 w-4" /></button><PlatformIcon p={c.platform} className="h-4 w-4" />
          <div className="min-w-0"><p className="truncate text-sm font-bold">{personName(c)}</p><p className="truncate text-[11px] text-app-muted">{c.participant_username ? `@${c.participant_username} · ` : ""}{c.platform === "INSTAGRAM" ? "Instagram" : "Facebook"} · {c.assigned_to ? `with ${nameOf(dir.data, c.assigned_to)}` : "unassigned"}</p></div></div>
        <div className="flex items-center gap-2">
          {c.status === "CONVERTED_TO_LEAD" ? <Badge tone="ok">{STATUS_LABEL[c.status]}</Badge> : <Select aria-label="Conversation status" className="h-8 w-48 text-xs" value={c.status} disabled={!canAct} onChange={(e) => act.mutate({ action: "set_status", conversation_id: c.id, status: e.target.value })}>{STAFF_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}</Select>}
          <Button size="sm" className="lg:hidden" onClick={onDetails}>Details</Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-app-bg p-3" data-testid="social-messages">
        {msgs.isLoading ? <Skeleton className="h-32" /> : msgs.error ? <ErrorState message={(msgs.error as Error).message} onRetry={() => msgs.refetch()} /> : !merged.length ? <p className="p-6 text-center text-sm text-app-muted">No messages yet.</p> :
          merged.map((x) => x.n ? <div key={x.n.id} className="mx-auto max-w-[85%] rounded-lg border border-dashed border-brand-yellow bg-brand-cream/70 px-3 py-1.5 text-xs" data-testid="social-note"><p className="flex items-center gap-1 font-semibold text-[#92400E]"><StickyNote className="h-3 w-3" />Internal note · {nameOf(dir.data, x.n.author_id)}</p><p className="whitespace-pre-wrap break-words">{x.n.body}</p><p className="mt-0.5 text-[10px] text-app-muted">{fmtDateTimeY(x.n.created_at)}</p></div> :
            x.m ? <div key={x.m.id} className={cn("flex", x.m.direction === "OUTBOUND" ? "justify-end" : "justify-start")}><div className={cn("max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm", x.m.direction === "OUTBOUND" ? "bg-brand-cream" : "bg-white", x.m.status === "FAILED" && "ring-1 ring-danger")} data-testid="social-bubble">
              {x.m.body && <p className="whitespace-pre-wrap break-words">{x.m.body}</p>}{!x.m.body && !x.m.attachments?.length && <p className="text-app-muted">[{x.m.kind}]</p>}
              {x.m.attachments?.map((a) => <Attachment key={a.idx} m={x.m!} a={a} />)}
              <p className="mt-0.5 text-[10px] text-app-muted">{fmtDateTimeY(x.m.created_at)}{x.m.direction === "OUTBOUND" ? ` · ${x.m.status.toLowerCase()}${x.m.sent_by ? ` · ${nameOf(dir.data, x.m.sent_by)}` : x.m.is_echo ? " · sent from the app" : ""}` : ""}</p>{x.m.error && <p className="text-[11px] text-danger">{x.m.error}</p>}</div></div> : null)}
        <div ref={end} />
      </div>
      <div className="space-y-2 border-t border-app-border p-3">
        {!canAct ? <p className="text-xs text-app-muted">This conversation is not assigned to you.</p> : <>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex overflow-hidden rounded-lg border border-app-border" role="tablist">{(["reply", "note"] as const).map((k) => <button key={k} role="tab" aria-selected={mode === k} className={cn("px-3 py-1 font-semibold", mode === k ? "bg-brand-yellow text-brand-charcoal" : "bg-white text-slate-600")} onClick={() => setMode(k)}>{k === "reply" ? "Reply" : "Internal note"}</button>)}</div>
            {mode === "reply" && <><span data-testid="window-badge"><Badge tone={c.is_test ? "gold" : w.open ? "ok" : "warn"}>{c.is_test ? "Test conversation — sending disabled" : w.open ? `Reply window open · ${fmtDuration(w.left / 1000)} left` : "Messaging window closed"}</Badge></span>
              <Select aria-label="Template language" className="h-7 w-24 text-xs" value={lang} onChange={(e) => setLang(e.target.value as typeof lang)}><option value="en">English</option><option value="te">తెలుగు</option><option value="hi">हिन्दी</option></Select>
              <Select aria-label="Insert a saved reply" className="h-7 w-44 text-xs" value="" onChange={(e) => { const t = tpls.data?.find((x) => x.id === e.target.value); if (t) setText(t.body.replace("{{name}}", c.participant_name?.split(" ")[0] ?? "")); }}><option value="">Saved replies…</option>{tpls.data?.filter((t) => t.is_active && t.language === lang).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</Select></>}
          </div>
          {mode === "reply" && !w.open && !c.is_test && <p className="text-xs text-warn">Meta only allows replies within its messaging window after the student’s last message. You can still add internal notes.</p>}
          <div className="flex gap-2"><Textarea rows={2} aria-label={mode === "reply" ? "Reply" : "Internal note"} placeholder={mode === "reply" ? "Write a reply — sent only when you press Send" : "Visible to staff only"} value={text} maxLength={mode === "reply" ? 1000 : 2000} onChange={(e) => setText(e.target.value)} />
            <Button variant="primary" loading={sending} disabled={!text.trim() || (mode === "reply" && (!w.open || c.is_test))} onClick={submit}><Send className="h-4 w-4" />{mode === "reply" ? "Send" : "Add"}</Button></div></>}
      </div>
    </Card>
  );
}

function Details({ c, role, base, onBack, hidden }: { c: SocialConversation; role: "ADMIN" | "COUNSELLOR"; base: string; onBack: () => void; hidden: boolean }) {
  const act = useSocialAction(); const dir = useDirectory(); const { toast } = useToast();
  const [f, setF] = useState({ full_name: c.contact_name ?? c.participant_name ?? "", mobile: c.contact_mobile ?? "", email: c.contact_email ?? "", programme: c.contact_programme ?? "", qualification: c.contact_qualification ?? "", city: c.contact_city ?? "", state: c.contact_state ?? "" });
  const [dlg, setDlg] = useState<null | "convert" | "link" | "assign">(null); const [fu, setFu] = useState(c.follow_up_at ? c.follow_up_at.slice(0, 16) : ""); const dirty = JSON.stringify(f) !== JSON.stringify({ full_name: c.contact_name ?? c.participant_name ?? "", mobile: c.contact_mobile ?? "", email: c.contact_email ?? "", programme: c.contact_programme ?? "", qualification: c.contact_qualification ?? "", city: c.contact_city ?? "", state: c.contact_state ?? "" });
  const canAct = role === "ADMIN" || !!c.assigned_to; const linked = !!c.lead_id;
  const F = (k: keyof typeof f, label: string, type = "text") => <label className="block text-xs font-semibold text-slate-600">{label}<Input type={type} className="mt-0.5 h-8 text-sm font-normal" value={f[k]} disabled={!canAct} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  const save = () => act.mutate({ action: "update_contact", conversation_id: c.id, contact: Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim())) }, { onSuccess: () => toast("success", "Details saved") });
  const sched = () => fu && act.mutate({ action: "set_followup", conversation_id: c.id, at: new Date(fu).toISOString() }, { onSuccess: () => toast("success", "Follow-up scheduled") });
  return (
    <Card className={cn("max-h-[75vh] space-y-3 overflow-y-auto p-3", hidden && "hidden lg:block")} data-testid="social-details">
      <button className="flex items-center gap-1 text-xs font-semibold text-brand-accent lg:hidden" onClick={onBack}><ArrowLeft className="h-3 w-3" />Back to messages</button>
      <div><p className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">Student</p><p className="text-sm font-bold">{personName(c)}</p><p className="text-xs text-app-muted">{c.participant_username ? `@${c.participant_username} · ` : ""}{c.platform === "INSTAGRAM" ? "Instagram" : "Facebook Messenger"}</p></div>
      <div className="rounded-lg bg-slate-50 p-2 text-xs"><p><span className="text-app-muted">Lead:</span> {c.leads ? <><LeadId code={c.leads.lead_code} className="mx-1" /><Link className="font-semibold text-brand-accent" href={`${base}/leads/${c.leads.id}`}>{c.leads.full_name}</Link></> : <span className="font-semibold">Not a lead yet</span>}</p>
        <p><span className="text-app-muted">Counsellor:</span> {nameOf(dir.data, c.assigned_to) ?? "Unassigned"}</p><p><span className="text-app-muted">First reply:</span> {fmtDuration(c.first_response_seconds)}</p></div>
      <div className="space-y-2">{F("full_name", "Name")}{F("mobile", "Mobile (collect in chat)", "tel")}{F("email", "Email", "email")}{F("programme", "Programme")}{F("qualification", "Qualification")}<div className="grid grid-cols-2 gap-2">{F("city", "City")}{F("state", "State")}</div>
        {canAct && <Button size="sm" disabled={!dirty} loading={act.isPending && act.variables?.action === "update_contact"} onClick={save}>Save details</Button>}</div>
      {canAct && <div className="space-y-1"><label className="block text-xs font-semibold text-slate-600">Next follow-up<Input type="datetime-local" className="mt-0.5 h-8 text-sm font-normal" value={fu} onChange={(e) => setFu(e.target.value)} /></label><Button size="sm" disabled={!fu} onClick={sched}>Schedule follow-up</Button></div>}
      {canAct && !linked && <div className="flex flex-wrap gap-2 border-t border-app-border pt-3"><Button variant="primary" size="sm" onClick={() => setDlg("convert")}>Create lead</Button><Button size="sm" onClick={() => setDlg("link")}>Link existing lead</Button></div>}
      {role === "ADMIN" && <Button size="sm" onClick={() => setDlg("assign")}>{c.assigned_to ? "Reassign counsellor" : "Assign counsellor"}</Button>}
      {dlg === "convert" && <ConvertDialog c={c} role={role} initial={f} onClose={() => setDlg(null)} />}{dlg === "link" && <LinkDialog c={c} onClose={() => setDlg(null)} />}{dlg === "assign" && <AssignDialog c={c} onClose={() => setDlg(null)} />}
    </Card>
  );
}
