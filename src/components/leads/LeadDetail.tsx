"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { Phone, MessageCircle, Mail, UserPlus, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory, nameOf } from "@/hooks/useData";
import { api, useInvalidateCrm, useUpdateLead } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Badge, OutcomeBadge, PriorityBadge, SourceBadge, StageBadge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, Field, Input, Select, Skeleton, Textarea } from "@/components/ui/primitives";
import { Tabs } from "@/components/ui/tabs";
import { DeleteLeadsDialog } from "./DeleteLeadsDialog";
import Link from "next/link";
import { FilePlus2 } from "lucide-react";
import { CreateApplicationDialog } from "@/components/applications/CreateApplicationDialog";
import { appHref, useLeadApplication } from "@/hooks/useApplications";
import { APP_STATUS_LABEL } from "@/lib/applications/template";
import { useRouter } from "next/navigation";
import { AssignDialog, ClosureDialog, VerifyAdmissionDialog } from "./Dialogs";
import { FOLLOW_UP_TYPES, FOLLOW_UP_TYPE_MAP, OUTCOMES, PRIORITIES, isClosed, STAGE_MAP, type CallOutcome, type FollowUpType, type Priority, type Stage } from "@/lib/constants";
import type { Activity, FollowUp, Lead } from "@/lib/types";
import { cn, duration, fmtDateTimeY, formatPhone, telHref, waHref } from "@/lib/utils";

type Tab = "overview" | "timeline" | "notes" | "calls" | "whatsapp" | "followups" | "application" | "attribution" | "assignment";
const TABS: { value: Tab; label: string }[] = [
  { value: "overview", label: "Overview" }, { value: "timeline", label: "Timeline" }, { value: "notes", label: "Notes" }, { value: "calls", label: "Call History" },
  { value: "whatsapp", label: "WhatsApp" }, { value: "followups", label: "Follow-ups" }, { value: "application", label: "Application" }, { value: "attribution", label: "Source Attribution" }, { value: "assignment", label: "Assignment History" },
];
const sb = () => supabaseBrowser();
const useLead = (id: string) => useQuery({ queryKey: ["lead", id], queryFn: async () => { const r = await sb().from("leads").select("*").eq("id", id).is("deleted_at", null).maybeSingle(); if (r.error) throw new Error(r.error.message); return r.data as Lead | null; } });
const useSub = <T,>(kind: string, id: string, table: string, order = "created_at", sel = "*", enabled = true) =>
  useQuery({ queryKey: ["lead", id, kind], enabled, queryFn: async () => unwrap(await sb().from(table).select(sel).eq("lead_id", id).order(order, { ascending: false }).limit(300)) as unknown as T[] });

/** Local datetime-input value (IST wall time) → ISO with +05:30. */
const istInputToIso = (v: string) => new Date(`${v}:00+05:30`).toISOString();
const defaultFollowUp = () => { const d = new Date(Date.now() + 24 * 3_600_000); const p = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }).format(d); return p.replace(" ", "T"); };

export function LeadDetail({ id, role }: { id: string; role: "ADMIN" | "COUNSELLOR" }) {
  const admin = role === "ADMIN"; const { data: lead, isLoading, error, refetch } = useLead(id); const { data: dir } = useDirectory();
  const [tab, setTab] = useState<Tab>("overview"); const [assign, setAssign] = useState(false); const [verify, setVerify] = useState(false); const [del, setDel] = useState(false); const router = useRouter();
  const inv = useInvalidateCrm(); const { toast } = useToast();
  if (isLoading) return <div className="space-y-3 p-5"><Skeleton className="h-8 w-1/2" /><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (error) return <div className="p-5"><ErrorState message={(error as Error).message} onRetry={() => refetch()} /></div>;
  if (!lead) return <div className="p-5"><EmptyState title="Lead not found" description="It may have been removed, or it is not assigned to you." /></div>;
  const closed = isClosed(lead.stage);
  const reopen = async () => { try { await api(`/api/leads/${id}/reopen`, "POST", {}); inv(); toast("success", "Lead reopened"); } catch (e) { toast("error", (e as Error).message); } };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-app-border bg-white p-4 pr-12">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><h2 className="truncate text-lg font-bold">{lead.full_name}</h2><StageBadge stage={lead.stage} /><PriorityBadge priority={lead.priority} />{lead.needs_review && <Badge tone="warn">Needs review</Badge>}{lead.is_synthetic && <Badge tone="neutral">TEST LEAD</Badge>}</div>
            <p className="mt-0.5 text-xs text-app-muted"><span className="font-mono">{lead.lead_code}</span> · {lead.programme ?? "Programme not set"} · {[lead.district, lead.state].filter(Boolean).join(", ") || "Location not set"} · Counsellor: {nameOf(dir, lead.assigned_to) ?? "Unassigned"}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {lead.mobile && <><a href={telHref(lead.mobile)} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-success px-3 text-sm font-semibold text-white"><Phone className="h-4 w-4" />Call</a><a href={waHref(lead.mobile)} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#128C7E] px-3 text-sm font-semibold text-white"><MessageCircle className="h-4 w-4" />WhatsApp</a></>}
            {lead.email && <a href={`mailto:${lead.email}`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-app-border bg-white px-3 text-sm font-semibold"><Mail className="h-4 w-4" />Email</a>}
            {admin && <Button onClick={() => setAssign(true)}><UserPlus className="h-4 w-4" />{lead.assigned_to ? "Reassign" : "Assign"}</Button>}
            {admin && lead.stage === "ADMISSION_PROCESSING" && <Button variant="primary" onClick={() => setVerify(true)}><ShieldCheck className="h-4 w-4" />Verify admission</Button>}
            {admin && <Button className="border-danger text-danger hover:bg-red-50" onClick={() => setDel(true)}><Trash2 className="h-4 w-4" />Delete lead</Button>}
            {admin && closed && <Button onClick={reopen}><RotateCcw className="h-4 w-4" />Reopen</Button>}
          </div>
        </div>
        {lead.next_follow_up_at && <p className={cn("mt-2 text-xs font-semibold", new Date(lead.next_follow_up_at) < new Date() ? "text-danger" : "text-brand-accent")}>Next follow-up: {fmtDateTimeY(lead.next_follow_up_at)}{new Date(lead.next_follow_up_at) < new Date() ? " — overdue" : ""}</p>}
      </header>
      <Tabs tabs={TABS} value={tab} onChange={setTab} className="border-b border-app-border bg-white px-2" />
      <div className="min-h-0 flex-1 overflow-y-auto bg-app-bg p-4">
        {tab === "overview" && <Overview lead={lead} admin={admin} />}
        {tab === "timeline" && <Timeline id={id} />}
        {tab === "notes" && <Notes id={id} />}
        {tab === "calls" && <Calls id={id} />}
        {tab === "whatsapp" && <WhatsAppTab lead={lead} />}
        {tab === "followups" && <FollowUps id={id} />}
        {tab === "application" && <ApplicationTab lead={lead} admin={admin} />}
        {tab === "attribution" && <Attribution id={id} lead={lead} />}
        {tab === "assignment" && <AssignmentHistory id={id} />}
      </div>
      {admin && del && <DeleteLeadsDialog open onOpenChange={(o) => !o && setDel(false)} leadIds={[id]} onDone={() => { setDel(false); router.refresh(); }} />}
      {admin && <AssignDialog open={assign} onOpenChange={setAssign} leadIds={[id]} reassign={!!lead.assigned_to} />}
      {verify && <VerifyAdmissionDialog open onOpenChange={setVerify} leadId={id} name={lead.full_name} />}
    </div>
  );
}

const KV = ({ k, v }: { k: string; v?: React.ReactNode }) => <div><dt className="text-[11px] font-semibold uppercase tracking-wide text-app-muted">{k}</dt><dd className="mt-0.5 break-words text-sm">{v || <span className="text-app-muted">—</span>}</dd></div>;

/** Call interaction panel + profile (spec §11). One save = one atomic transaction (status, outcome, note, follow-up). */
function Overview({ lead, admin }: { lead: Lead; admin: boolean }) {
  const closed = isClosed(lead.stage); const locked = !admin && (closed || lead.stage === "ADMISSION_CONFIRMED");
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <div className="space-y-4 xl:col-span-3">
        {locked ? <Card className="p-4 text-sm text-app-muted">This lead is {STAGE_MAP[lead.stage].label.toLowerCase()}. Only an administrator can change it.</Card> : <CallPanel lead={lead} admin={admin} />}
        <ProfileCard lead={lead} admin={admin} />
      </div>
      <div className="space-y-4 xl:col-span-2">
        <Card className="p-4"><h3 className="mb-3 text-sm font-bold">Contact & consent</h3><dl className="grid grid-cols-2 gap-3"><KV k="Mobile" v={formatPhone(lead.mobile)} /><KV k="Alternate" v={lead.alternate_mobile ? formatPhone(lead.alternate_mobile) : null} /><KV k="Email" v={lead.email} /><KV k="Language" v={lead.preferred_language} /><KV k="Consent" v={lead.consent_given ? <Badge tone="ok">Given {lead.consent_at ? fmtDateTimeY(lead.consent_at) : ""}</Badge> : <Badge tone="warn">Not recorded</Badge>} /><KV k="Enquiries" v={lead.total_enquiries} /></dl></Card>
        <Card className="p-4"><h3 className="mb-3 text-sm font-bold">Engagement</h3><dl className="grid grid-cols-2 gap-3"><KV k="Latest outcome" v={lead.latest_call_outcome ? <OutcomeBadge outcome={lead.latest_call_outcome} /> : null} /><KV k="Attempts" v={lead.contact_attempts} /><KV k="Last contacted" v={lead.last_contacted_at ? fmtDateTimeY(lead.last_contacted_at) : "Never"} /><KV k="Created" v={fmtDateTimeY(lead.created_at)} /><KV k="Source" v={<SourceBadge source={lead.acquisition_source} platform={lead.acquisition_platform} />} /><KV k="Campaign" v={lead.campaign_name} />{lead.closure_reason && <div className="col-span-2"><KV k="Closure reason" v={lead.closure_reason} /></div>}</dl></Card>
        {admin && <EraseLead lead={lead} />}
      </div>
    </div>
  );
}

function CallPanel({ lead, admin }: { lead: Lead; admin: boolean }) {
  const [outcome, setOutcome] = useState<CallOutcome | "">(""); const [stage, setStage] = useState<Stage | "">(""); const [note, setNote] = useState(""); const [mins, setMins] = useState("");
  const [fuOn, setFuOn] = useState(false); const [fuAt, setFuAt] = useState(defaultFollowUp()); const [fuType, setFuType] = useState<FollowUpType>("PHONE_CALL"); const [fuPri, setFuPri] = useState<Priority>("MEDIUM"); const [priority, setPriority] = useState<Priority | "">("");
  const [closing, setClosing] = useState<Stage | null>(null); const [verify, setVerify] = useState(false); const [err, setErr] = useState<string | null>(null);
  const upd = useUpdateLead({ quiet: true }); const { toast } = useToast();
  const needsFu = outcome === "CALLBACK_REQUESTED" || stage === "COUNSELLING_SCHEDULED";
  const reset = () => { setOutcome(""); setStage(""); setNote(""); setMins(""); setFuOn(false); setPriority(""); setErr(null); };
  const save = (closure?: string) => {
    setErr(null);
    if (!outcome && !stage && !note.trim() && !priority && !(fuOn || needsFu)) return setErr("Choose a call outcome, status, note or follow-up first.");
    if (stage === "ADMISSION_CONFIRMED") return setVerify(true);
    if (stage && isClosed(stage) && !closure) return setClosing(stage);
    if (needsFu && !fuAt) return setErr("A follow-up date and time is required.");
    upd.mutate({ id: lead.id, expected_version: lead.version, ...(stage ? { stage } : {}), ...(outcome ? { call_outcome: outcome } : {}), ...(mins ? { call_duration: Math.round(Number(mins) * 60) } : {}), ...(note.trim() ? { note: note.trim() } : {}), ...(priority ? { priority } : {}), ...(closure ? { closure_reason: closure } : {}), ...((fuOn || needsFu) ? { follow_up_at: istInputToIso(fuAt), follow_up_type: fuType, follow_up_priority: fuPri } : {}) },
      { onSuccess: () => { toast("success", "Saved — lead updated"); reset(); setClosing(null); }, onError: (e) => { setErr(e.message); setClosing(null); } });
  };
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-bold">Log call / update lead</h3>{lead.mobile && <a href={telHref(lead.mobile)} className="text-xs font-semibold text-brand-accent">Dial {formatPhone(lead.mobile)}</a>}</div>
      {err && <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-danger">{err}</div>}
      <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="Call outcome">
        {OUTCOMES.map((o) => <button key={o.value} type="button" role="radio" aria-checked={outcome === o.value} onClick={() => setOutcome(outcome === o.value ? "" : o.value)} className={cn("rounded-full border px-3 py-1.5 text-xs font-semibold transition", outcome === o.value ? "border-brand-yellow bg-brand-cream text-brand-accent" : "border-app-border bg-white text-app-muted hover:bg-slate-50")}>{o.label}</button>)}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Lead status"><Select value={stage} onChange={(e) => setStage(e.target.value as Stage | "")}><option value="">Keep “{STAGE_MAP[lead.stage].label}”</option>{Object.values(STAGE_MAP).filter((s) => s.value !== lead.stage && (admin || s.value !== "ADMISSION_CONFIRMED")).map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select></Field>
        <Field label="Priority"><Select value={priority} onChange={(e) => setPriority(e.target.value as Priority | "")}><option value="">Keep “{lead.priority.toLowerCase()}”</option>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select></Field>
        <Field label="Call length (min)"><Input type="number" min={0} max={600} step="0.5" inputMode="decimal" value={mins} onChange={(e) => setMins(e.target.value)} /></Field>
      </div>
      <Field label="Notes" className="mt-3"><Textarea rows={3} maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did the student or parent say?" /></Field>
      <label className="mt-3 flex items-center gap-2 text-sm font-semibold"><input type="checkbox" className="h-4 w-4 accent-[#FFC914]" checked={fuOn || needsFu} disabled={needsFu} onChange={(e) => setFuOn(e.target.checked)} />Schedule a follow-up{needsFu && <span className="text-xs font-normal text-warn">(required for this choice)</span>}</label>
      {(fuOn || needsFu) && <div className="mt-2 grid gap-3 sm:grid-cols-3"><Field label="Date & time (IST)"><Input type="datetime-local" value={fuAt} onChange={(e) => setFuAt(e.target.value)} /></Field><Field label="Type"><Select value={fuType} onChange={(e) => setFuType(e.target.value as FollowUpType)}>{FOLLOW_UP_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select></Field><Field label="Follow-up priority"><Select value={fuPri} onChange={(e) => setFuPri(e.target.value as Priority)}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select></Field></div>}
      <div className="mt-4 flex justify-end"><Button variant="primary" size="lg" className="w-full sm:w-auto" loading={upd.isPending} onClick={() => save()}>Save</Button></div>
      {closing && <ClosureDialog open onOpenChange={(o) => !o && setClosing(null)} stage={closing} loading={upd.isPending} onConfirm={(r) => save(r)} />}
      {verify && <VerifyAdmissionDialog open onOpenChange={setVerify} leadId={lead.id} name={lead.full_name} onDone={reset} />}
    </Card>
  );
}

function ProfileCard({ lead, admin }: { lead: Lead; admin: boolean }) {
  const [edit, setEdit] = useState(false); const upd = useUpdateLead();
  const { register, handleSubmit } = useForm({ values: { full_name: lead.full_name, mobile: lead.mobile ?? "", alternate_mobile: lead.alternate_mobile ?? "", email: lead.email ?? "", state: lead.state ?? "", district: lead.district ?? "", qualification: lead.qualification ?? "", stream: lead.stream ?? "", programme: lead.programme ?? "", preferred_language: lead.preferred_language ?? "" } });
  const save = handleSubmit((v) => { const fields = Object.fromEntries(Object.entries(v).filter(([k, val]) => val !== ((lead as any)[k] ?? ""))); if (!Object.keys(fields).length) return setEdit(false); upd.mutate({ id: lead.id, expected_version: lead.version, fields }, { onSuccess: () => setEdit(false) }); });
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between"><h3 className="text-sm font-bold">Student profile</h3>{!edit && <Button size="sm" onClick={() => setEdit(true)}>Edit</Button>}</div>
      {!edit ? <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3"><KV k="Name" v={lead.full_name} /><KV k="Programme" v={lead.programme} /><KV k="Qualification" v={lead.qualification} /><KV k="Stream" v={lead.stream} /><KV k="State" v={lead.state} /><KV k="District" v={lead.district} /></dl> : (
        <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
          {([["full_name", "Name"], ["mobile", "Mobile"], ["alternate_mobile", "Alternate mobile"], ["email", "Email"], ["state", "State"], ["district", "District"], ["qualification", "Qualification"], ["stream", "Stream"], ["programme", "Programme"], ["preferred_language", "Language"]] as const).map(([k, l]) => <Field key={k} label={l}><Input {...register(k)} disabled={!admin && (k === "mobile")} /></Field>)}
          <div className="col-span-full flex justify-end gap-2"><Button type="button" onClick={() => setEdit(false)}>Cancel</Button><Button type="submit" variant="primary" loading={upd.isPending}>Save changes</Button></div>
        </form>
      )}
    </Card>
  );
}

function EraseLead({ lead }: { lead: Lead }) {
  const [open, setOpen] = useState(false); const [typed, setTyped] = useState(""); const inv = useInvalidateCrm(); const { toast } = useToast();
  return (
    <Card className="border-red-200 p-4"><h3 className="text-sm font-bold text-danger">Data erasure</h3><p className="mt-1 text-xs text-app-muted">On a verified deletion request, personal details are permanently anonymised. The audit trail keeps only that an erasure happened.</p>
      {!open ? <Button size="sm" variant="danger" className="mt-3" onClick={() => setOpen(true)}><Trash2 className="h-4 w-4" />Erase personal data…</Button> : (
        <div className="mt-3 space-y-2"><Input aria-label="Type ERASE to confirm" placeholder="Type ERASE to confirm" value={typed} onChange={(e) => setTyped(e.target.value)} /><div className="flex gap-2"><Button size="sm" onClick={() => setOpen(false)}>Cancel</Button><Button size="sm" variant="danger" disabled={typed !== "ERASE"} onClick={async () => { try { await api(`/api/leads/${lead.id}/erase`, "POST", { confirm: "ERASE" }); inv(); toast("success", "Personal data erased"); setOpen(false); } catch (e) { toast("error", (e as Error).message); } }}>Erase permanently</Button></div></div>)}
    </Card>
  );
}

const Empty = ({ t }: { t: string }) => <Card className="p-6 text-center text-sm text-app-muted">{t}</Card>;
function Timeline({ id }: { id: string }) {
  const { data, isLoading } = useSub<Activity>("activities", id, "lead_activities"); const { data: dir } = useDirectory();
  if (isLoading) return <Skeleton className="h-40 w-full" />; if (!data?.length) return <Empty t="No activity yet." />;
  return <Card className="p-4"><ol className="relative space-y-4 border-l-2 border-app-border pl-5">{data.map((a) => <li key={a.id} className="relative"><span className="absolute -left-[1.6rem] top-1.5 h-2.5 w-2.5 rounded-full bg-brand-yellow ring-4 ring-white" /><p className="text-sm">{a.summary}</p><p className="text-xs text-app-muted">{a.actor_id ? nameOf(dir, a.actor_id) : "System"} · {fmtDateTimeY(a.created_at)}</p></li>)}</ol></Card>;
}
function Notes({ id }: { id: string }) {
  const { data } = useSub<{ id: string; body: string; author_id: string | null; created_at: string }>("notes", id, "lead_notes"); const { data: dir } = useDirectory(); const [t, setT] = useState(""); const upd = useUpdateLead({ quiet: true }); const { toast } = useToast();
  const lead = useLead(id).data;
  return (
    <div className="space-y-3">
      <Card className="p-3"><Textarea rows={3} aria-label="New note" placeholder="Add a note…" value={t} onChange={(e) => setT(e.target.value)} maxLength={5000} /><div className="mt-2 flex justify-end"><Button variant="primary" size="sm" disabled={!t.trim() || !lead} loading={upd.isPending} onClick={() => upd.mutate({ id, expected_version: lead!.version, note: t.trim() }, { onSuccess: () => { setT(""); toast("success", "Note added"); } })}>Add note</Button></div></Card>
      {!data?.length ? <Empty t="No notes yet." /> : data.map((n) => <Card key={n.id} className="p-3"><p className="whitespace-pre-wrap text-sm">{n.body}</p><p className="mt-1 text-xs text-app-muted">{nameOf(dir, n.author_id) ?? "System"} · {fmtDateTimeY(n.created_at)}</p></Card>)}
    </div>
  );
}
function Calls({ id }: { id: string }) {
  const { data, isLoading } = useSub<{ id: string; outcome: CallOutcome; duration_seconds: number | null; notes: string | null; counsellor_id: string | null; called_at: string; source: string }>("calls", id, "call_logs", "called_at"); const { data: dir } = useDirectory();
  if (isLoading) return <Skeleton className="h-32 w-full" />; if (!data?.length) return <Empty t="No calls logged yet." />;
  return <div className="space-y-2">{data.map((c) => <Card key={c.id} className="p-3"><div className="flex flex-wrap items-center gap-2"><OutcomeBadge outcome={c.outcome} /><span className="text-xs text-app-muted">{fmtDateTimeY(c.called_at)} · {nameOf(dir, c.counsellor_id) ?? c.source}{c.duration_seconds ? ` · ${duration(c.duration_seconds)}` : ""}</span></div>{c.notes && <p className="mt-1.5 whitespace-pre-wrap text-sm">{c.notes}</p>}</Card>)}</div>;
}
function WhatsAppTab({ lead }: { lead: Lead }) {
  const { data, isLoading } = useSub<{ id: string; direction: string; body: string | null; status: string; created_at: string; template_name: string | null }>("wa", lead.id, "whatsapp_messages", "created_at");
  return <div className="space-y-3">
    <Card className="flex items-center justify-between p-3"><p className="text-sm text-app-muted">Messages received through the official WhatsApp Business number appear here.</p>{lead.mobile && <a href={waHref(lead.mobile)} target="_blank" rel="noreferrer" className="shrink-0 text-xs font-semibold text-[#128C7E]">Open in WhatsApp ↗</a>}</Card>
    {isLoading ? <Skeleton className="h-32" /> : !data?.length ? <Empty t="No WhatsApp messages stored for this lead." /> : <Card className="space-y-2 p-3">{[...data].reverse().map((m) => <div key={m.id} className={cn("flex", m.direction === "OUTBOUND" ? "justify-end" : "justify-start")}><div className={cn("max-w-[80%] rounded-2xl px-3 py-2 text-sm", m.direction === "OUTBOUND" ? "bg-brand-cream" : "bg-slate-100")}><p className="whitespace-pre-wrap">{m.body ?? (m.template_name ? `[Template: ${m.template_name}]` : "[media]")}</p><p className="mt-0.5 text-[10px] text-app-muted">{fmtDateTimeY(m.created_at)}{m.direction === "OUTBOUND" ? ` · ${m.status.toLowerCase()}` : ""}</p></div></div>)}</Card>}
  </div>;
}
function FollowUps({ id }: { id: string }) {
  const { data, isLoading } = useSub<FollowUp>("fu", id, "follow_ups", "scheduled_at"); const { data: dir } = useDirectory(); const inv = useInvalidateCrm(); const { toast } = useToast(); const [resch, setResch] = useState<FollowUp | null>(null);
  const act = async (fu: FollowUp, body: object, ok: string) => { try { await api(`/api/follow-ups/${fu.id}`, "POST", body); inv(); toast("success", ok); setResch(null); } catch (e) { toast("error", (e as Error).message); } };
  if (isLoading) return <Skeleton className="h-32 w-full" />; if (!data?.length) return <Empty t="No follow-ups scheduled. Schedule one from “Log call / update lead”." />;
  return <div className="space-y-2">{data.map((f) => { const late = f.status === "PENDING" && new Date(f.scheduled_at) < new Date(); return (
    <Card key={f.id} className={cn("p-3", late && "border-red-200")}><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="text-sm font-semibold">{FOLLOW_UP_TYPE_MAP[f.type]} <Badge tone={f.status === "COMPLETED" ? "ok" : f.status === "CANCELLED" ? "neutral" : late ? "danger" : "info"}>{late ? "Overdue" : f.status.toLowerCase()}</Badge></p><p className="text-xs text-app-muted">{fmtDateTimeY(f.scheduled_at)} · {nameOf(dir, f.counsellor_id) ?? "Unassigned"}{f.reschedule_count ? ` · rescheduled ${f.reschedule_count}×` : ""}</p>{f.notes && <p className="mt-1 text-sm">{f.notes}</p>}</div>
      {f.status === "PENDING" && <div className="flex gap-1.5"><Button size="sm" variant="primary" onClick={() => act(f, { action: "complete" }, "Follow-up completed")}>Complete</Button><Button size="sm" onClick={() => setResch(f)}>Reschedule</Button><Button size="sm" onClick={() => act(f, { action: "cancel" }, "Follow-up cancelled")}>Cancel</Button></div>}</div></Card>); })}
    {resch && <RescheduleDialog fu={resch} onClose={() => setResch(null)} onSubmit={(at, reason) => act(resch, { action: "reschedule", scheduled_at: istInputToIso(at), reason }, "Follow-up rescheduled")} />}</div>;
}
import { Dialog } from "@/components/ui/overlay";
export function RescheduleDialog({ fu, onClose, onSubmit }: { fu: { scheduled_at: string }; onClose: () => void; onSubmit: (at: string, reason: string) => void }) {
  const [at, setAt] = useState(defaultFollowUp()); const [reason, setReason] = useState("");
  return <Dialog open onOpenChange={(o) => !o && onClose()} title="Reschedule follow-up" description={`Currently ${fmtDateTimeY(fu.scheduled_at)}`}><div className="space-y-3"><Field label="New date & time (IST)"><Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field><Field label="Reason *"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Student asked to call after exams" /></Field><div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={reason.trim().length < 3 || !at} onClick={() => onSubmit(at, reason.trim())}>Reschedule</Button></div></div></Dialog>;
}
function ApplicationTab({ lead, admin }: { lead: Lead; admin: boolean }) {
  const { data } = useQuery({ queryKey: ["lead", lead.id, "application"], queryFn: async () => { const [a, d] = await Promise.all([sb().from("applications").select("*").eq("lead_id", lead.id).maybeSingle(), sb().from("admissions").select("*").eq("lead_id", lead.id).maybeSingle()]); return { app: a.data as any, adm: d.data as any }; } });
  const inv = useInvalidateCrm(); const { toast } = useToast(); const [ref, setRef] = useState<string | null>(null);
  const save = async (patch: object) => { try { await api(`/api/leads/${lead.id}/application`, "POST", patch); inv(); toast("success", "Application updated"); } catch (e) { toast("error", (e as Error).message); } };
  const managed = useLeadApplication(lead.id); const [createOpen, setCreateOpen] = useState(false);
  const m = managed.data; const role = admin ? "ADMIN" : "COUNSELLOR";
  const app = data?.app; const statuses = ["NOT_STARTED", "PENDING", "VERIFIED", "REJECTED"] as const;
  const check = (label: string, key: "document_status" | "eligibility_status" | "fee_status") => <Field label={label}><Select value={app?.[key] ?? "NOT_STARTED"} onChange={(e) => save({ [key]: e.target.value })} disabled={!app?.started_at}>{statuses.map((s) => <option key={s} value={s} disabled={!admin && (s === "VERIFIED" || s === "REJECTED")}>{s.replace("_", " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</option>)}</Select></Field>;
  return (
    <div className="space-y-3">
      <Card className="p-4"><h3 className="mb-2 text-sm font-bold">Admission application</h3>
        {m?.method ? <div className="flex flex-wrap items-center gap-3 text-sm"><span className="font-mono font-semibold">{m.reference_number}</span><Badge tone="info">{m.method === "ONLINE" ? "Online" : "Offline"}</Badge><Badge tone="neutral">{APP_STATUS_LABEL[m.app_status ?? "DRAFT"] ?? m.app_status}</Badge><Link className="ml-auto text-sm font-semibold text-brand-accent hover:underline" href={appHref(role, m.id)}>Open application</Link></div>
          : <div className="flex flex-wrap items-center gap-3"><p className="text-sm text-app-muted">No online or offline application has been created for this student.</p><Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}><FilePlus2 className="h-4 w-4" />Create application</Button></div>}
        <CreateApplicationDialog open={createOpen} onOpenChange={setCreateOpen} role={role} lead={lead} />
      </Card>
      <Card className="p-4"><h3 className="mb-3 text-sm font-bold">Application tracking</h3>
        <div className="mb-3 flex flex-wrap gap-2">{!app?.started_at && <Button size="sm" variant="primary" onClick={() => save({ started: true })}>Mark application started</Button>}{app?.started_at && !app.submitted_at && <Button size="sm" variant="primary" onClick={() => save({ submitted: true })}>Mark application submitted</Button>}</div>
        <dl className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3"><KV k="Started" v={app?.started_at ? fmtDateTimeY(app.started_at) : null} /><KV k="Submitted" v={app?.submitted_at ? fmtDateTimeY(app.submitted_at) : null} /><KV k="Reference" v={app?.reference_number} /></dl>
        {app?.started_at && <div className="grid gap-3 sm:grid-cols-3">{check("Documents", "document_status")}{check("Eligibility", "eligibility_status")}{check("Fee payment", "fee_status")}</div>}
        {app?.started_at && <Field label="Application reference" className="mt-3"><div className="flex gap-2"><Input defaultValue={app.reference_number ?? ""} onChange={(e) => setRef(e.target.value)} maxLength={60} /><Button disabled={ref == null} onClick={() => save({ reference_number: ref })}>Save</Button></div></Field>}
        {!admin && <p className="mt-3 text-xs text-app-muted">Only an administrator can mark documents, eligibility or fees as Verified.</p>}
      </Card>
      <Card className="p-4"><h3 className="mb-2 text-sm font-bold">Admission verification</h3>{data?.adm?.status === "VERIFIED" ? <p className="text-sm"><Badge tone="ok">Verified</Badge> on {fmtDateTimeY(data.adm.verified_at)}{data.adm.notes ? ` — ${data.adm.notes}` : ""}</p> : <p className="text-sm text-app-muted">Not yet verified. {admin ? "Move the lead to Admission Processing, then verify." : "An administrator verifies admissions."}</p>}</Card>
    </div>
  );
}
function Attribution({ id, lead }: { id: string; lead: Lead }) {
  const { data, isLoading } = useSub<any>("enq", id, "lead_enquiries", "received_at");
  if (isLoading) return <Skeleton className="h-32" />;
  return <div className="space-y-2"><Card className="p-3 text-sm"><b>Original source:</b> <SourceBadge source={lead.acquisition_source} platform={lead.acquisition_platform} /> <span className="text-xs text-app-muted">— kept even when the student enquires again through another channel.</span></Card>
    {!data?.length ? <Empty t="No touchpoints recorded." /> : data.map((e: any, i: number) => <Card key={e.id} className="p-3"><div className="flex flex-wrap items-center gap-2"><Badge tone="info">{e.channel}</Badge>{i === data.length - 1 && <Badge tone="ok">First touch</Badge>}{e.was_duplicate && <Badge tone="warn">Repeat enquiry</Badge>}<span className="text-xs text-app-muted">{fmtDateTimeY(e.received_at)}</span></div>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3"><KV k="Type" v={e.enquiry_type} /><KV k="Campaign" v={e.campaign_name} /><KV k="Ad set" v={e.adset_name} /><KV k="Ad" v={e.ad_name} /><KV k="Form ID" v={e.form_id} /><KV k="UTM source" v={e.utm_source} /><KV k="UTM medium" v={e.utm_medium} /><KV k="UTM campaign" v={e.utm_campaign} /><KV k="Programme" v={e.programme_interest} /><div className="col-span-full"><KV k="Page" v={e.page_url} /></div></dl></Card>)}</div>;
}
function AssignmentHistory({ id }: { id: string }) {
  const { data, isLoading } = useSub<any>("asg", id, "lead_assignments", "assigned_at"); const { data: dir } = useDirectory();
  if (isLoading) return <Skeleton className="h-32" />; if (!data?.length) return <Empty t="This lead has never been assigned." />;
  return <Card className="divide-y divide-app-border">{data.map((a: any) => <div key={a.id} className="p-3 text-sm"><b>{nameOf(dir, a.assigned_to) ?? "Unassigned"}</b> <span className="text-xs text-app-muted">· {a.method.toLowerCase().replace("_", " ")} by {a.assigned_by ? nameOf(dir, a.assigned_by) : "automatic rule"} · {fmtDateTimeY(a.assigned_at)}</span>{a.reason && <p className="text-xs text-app-muted">{a.reason}</p>}{a.first_contact_at && <p className="text-xs text-success">First contact {fmtDateTimeY(a.first_contact_at)}</p>}</div>)}</Card>;
}
