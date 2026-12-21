"use client";
import { LeadId } from "@/components/ui/LeadId";
import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useScope } from "@/hooks/useScope";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badges";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Textarea } from "@/components/ui/primitives";
import { Dialog } from "@/components/ui/overlay";
import { fmtDateTimeY, formatPhone, relativeTime } from "@/lib/utils";

type Tab = "pending" | "high" | "repeat" | "resolved" | "separate";
const TABS: { id: Tab; label: string; count: (s: Summary) => number }[] = [
  { id: "pending", label: "Pending review", count: (s) => s.pending },
  { id: "high", label: "High-confidence matches", count: (s) => s.high_confidence },
  { id: "repeat", label: "Repeat enquiry history", count: (s) => s.repeat_enquiries },
  { id: "resolved", label: "Resolved duplicates", count: (s) => s.resolved },
  { id: "separate", label: "Confirmed separate students", count: (s) => s.separate },
];
type Summary = { pending: number; snoozed: number; high_confidence: number; resolved: number; separate: number; repeat_enquiries: number };
const CATEGORY: Record<string, { label: string; tone: "danger" | "warn" | "info" | "neutral"; help: string }> = {
  HIGH_CONFIDENCE: { label: "High-confidence match", tone: "danger", help: "Similar name and the same contact details — probably the same student." },
  AMBIGUOUS: { label: "Needs a decision", tone: "warn", help: "More than one contact field matches but the names differ." },
  SHARED_CONTACT: { label: "Shared contact", tone: "info", help: "Different names on one phone or e-mail — often siblings or a shared parent number." },
};
const FIELD: Record<string, string> = { MOBILE: "Mobile", ALTERNATE_MOBILE: "Alternate mobile", EMAIL: "Email" };
const STATUS: Record<string, string> = { OPEN: "Pending", MERGED: "Merged", LINKED: "Linked as repeat enquiry", KEPT_SEPARATE: "Kept separate", DISMISSED: "Kept separate" };

function Row({ k, v, hit }: { k: string; v: React.ReactNode; hit?: boolean }) {
  return <div className={`flex justify-between gap-3 py-0.5 text-xs ${hit ? "rounded bg-brand-cream px-1 font-semibold" : ""}`}><dt className="shrink-0 text-app-muted">{k}</dt><dd className="min-w-0 break-words text-right">{v ?? "—"}</dd></div>;
}
function LeadCard({ l, title, fields, survivor }: { l: any; title: string; fields: string[]; survivor?: boolean }) {
  const hit = (f: string) => fields.includes(f);
  return (
    <div className={`min-w-0 rounded-lg border p-3 ${survivor ? "border-brand-yellow bg-brand-cream/40" : "border-app-border bg-slate-50"}`}>
      <div className="flex items-center justify-between gap-2"><p className="text-[10px] font-bold uppercase text-app-muted">{title}</p>{survivor && <Badge tone="warn">Record that will be kept</Badge>}</div>
      <Link href={`/admin/leads/${l.id}`} className="font-semibold hover:text-brand-accent">{l.full_name}</Link> <LeadId code={l.lead_code} />
      <dl className="mt-1">
        <Row k="Mobile" v={formatPhone(l.mobile)} hit={hit("MOBILE")} />
        <Row k="Alternate mobile" v={l.alternate_mobile ? formatPhone(l.alternate_mobile) : null} hit={hit("ALTERNATE_MOBILE")} />
        <Row k="Email" v={l.email} hit={hit("EMAIL")} />
        <Row k="Programme" v={l.programme} />
        <Row k="Location" v={[l.district, l.state].filter(Boolean).join(", ") || null} />
        <Row k="Source" v={[l.acquisition_source, l.source_detail].filter(Boolean).join(" · ")} />
        <Row k="Campaign" v={l.campaign_name} />
        <Row k="Counsellor" v={l.assigned_name ?? "Unassigned"} />
        <Row k="Stage" v={String(l.stage ?? "").replace(/_/g, " ").toLowerCase()} />
        <Row k="First enquiry" v={fmtDateTimeY(l.first_enquiry_at)} />
        <Row k="Latest enquiry" v={fmtDateTimeY(l.latest_enquiry_at)} />
        <Row k="Enquiries" v={l.enquiries} />
        <Row k="Consent" v={l.consent_given ? `Given ${fmtDateTimeY(l.consent_at)} · ${l.consent_records} record(s)${l.consent_version ? ` · v${l.consent_version}` : ""}` : `Not given · ${l.consent_records} record(s)`} />
        <Row k="Notes · activity · calls · messages" v={`${l.notes} · ${l.activities} · ${l.calls} · ${l.messages}`} />
        <Row k="Application" v={l.applications ? `${String(l.application_status ?? "started").replace(/_/g, " ").toLowerCase()}` : "None"} />
        <Row k="Admission" v={l.admission_status === "NOT_STARTED" ? "None" : String(l.admission_status).replace(/_/g, " ").toLowerCase()} />
      </dl>
    </div>
  );
}

function ReviewDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useToast(); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [confirm, setConfirm] = useState<null | "MERGE" | "LINK_REPEAT">(null);
  const [survivor, setSurvivor] = useState<string | null>(null); const [sharedGuardian, setSharedGuardian] = useState(false);
  const q = useQuery({ queryKey: ["leads", "dup-detail", id], queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_duplicate_detail", { p_id: id })) as any });
  const d = q.data; const open = d?.candidate?.status === "OPEN"; const keep = survivor ?? d?.suggested_survivor;
  const run = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try { await api(`/api/duplicates/${id}`, "POST", { action, note: note || undefined, ...extra }); toast("success", action === "MERGE" ? "Merged — history from both records is kept" : action === "LINK_REPEAT" ? "Linked as a repeat enquiry" : action === "KEEP_SEPARATE" ? "Kept as separate students" : "Saved — it will come back for review later"); onDone(); }
    catch (e) { toast("error", (e as Error).message); setBusy(false); setConfirm(null); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Compare records" description="Nothing is merged unless you confirm it. Names, phone numbers and e-mails alone never merge students." className="max-w-3xl">
      {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2"><Badge tone={CATEGORY[d.candidate.category]?.tone ?? "neutral"}>{CATEGORY[d.candidate.category]?.label ?? d.candidate.category}</Badge>
            <span className="text-xs text-app-muted">Matching: {d.candidate.match_fields.map((f: string) => FIELD[f] ?? f).join(", ") || "—"}{d.candidate.score != null ? ` · name similarity ${Math.round(d.candidate.score * 100)}%` : ""}</span>
            {d.candidate.reopened_at && <Badge tone="warn">Reopened — matching information changed</Badge>}</div>
          <p className="text-xs text-app-muted">{CATEGORY[d.candidate.category]?.help}</p>
          <div className="grid gap-3 md:grid-cols-2"><LeadCard l={d.a} title="This lead" fields={d.candidate.match_fields} survivor={open && keep === d.a.id} /><LeadCard l={d.b} title="Matches" fields={d.candidate.match_fields} survivor={open && keep === d.b.id} /></div>
          {d.merge_blocked_reason && <p className="rounded-lg bg-red-50 p-2.5 text-xs text-danger" role="alert">{d.merge_blocked_reason}</p>}
          {d.merge_requires_resolution && !d.merge_blocked_reason && <p className="rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800">Both students have an application record. The record with the more advanced application is kept; the other draft application stays archived with its record (nothing is deleted). You will be asked to confirm this.</p>}
          {d.history?.length > 0 && <div className="rounded-lg bg-slate-50 p-2.5 text-xs"><p className="mb-1 font-semibold">Review history</p>{d.history.map((h: any, i: number) => <p key={i} className="text-app-muted">{fmtDateTimeY(h.at)} · {h.action.replace(/_/g, " ").toLowerCase()}{h.by ? ` · ${h.by}` : ""}{h.note ? ` — ${h.note}` : ""}</p>)}</div>}
          {open && confirm === null && <>
            <Textarea rows={2} maxLength={500} placeholder="Optional note for the audit trail" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Review note" />
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={sharedGuardian} onChange={(e) => setSharedGuardian(e.target.checked)} /> Different students sharing a parent or guardian contact</label>
            <div className="flex flex-wrap justify-end gap-2">
              <Link href={`/admin/leads/${d.a.id}`} className="inline-flex h-9 items-center rounded-lg border border-app-border px-3 text-sm font-semibold hover:bg-slate-50">Open lead profile</Link>
              <Button disabled={busy} onClick={() => run("REVIEW_LATER", { snooze_days: 7 })}>Review later</Button>
              <Button disabled={busy} onClick={() => run("KEEP_SEPARATE", { shared_guardian: sharedGuardian })}>Keep as separate</Button>
              <Button disabled={busy || !!d.merge_blocked_reason} onClick={() => setConfirm("LINK_REPEAT")}>Link as repeat enquiry</Button>
              <Button variant="primary" disabled={busy || !!d.merge_blocked_reason} onClick={() => setConfirm("MERGE")}>Merge</Button>
            </div></>}
          {open && confirm !== null && (
            <div className="space-y-2 rounded-lg border border-brand-yellow bg-brand-cream/50 p-3">
              <p className="text-sm font-semibold">{confirm === "MERGE" ? "Merge these records into one student?" : "Link as a repeat enquiry of the kept student?"}</p>
              <p className="text-xs">Enquiry history, notes, calls, messages, consent history, counsellor assignment history and the original source are moved to the kept record. The other record is archived (not deleted). This is recorded in the audit log and cannot be undone automatically.</p>
              <div className="flex flex-wrap items-center gap-2 text-xs"><span className="font-semibold">Keep:</span>
                {[d.a, d.b].map((l: any) => <label key={l.id} className="flex items-center gap-1"><input type="radio" name="keep" checked={keep === l.id} onChange={() => setSurvivor(l.id)} />{l.full_name} ({l.lead_code})</label>)}</div>
              <div className="flex justify-end gap-2"><Button disabled={busy} onClick={() => setConfirm(null)}>Back</Button>
                <Button variant="primary" loading={busy} onClick={() => run(confirm, { survivor: keep, resolution: d.merge_requires_resolution ?? undefined })}>{confirm === "MERGE" ? "Confirm merge" : "Confirm link"}</Button></div>
            </div>)}
          {!open && <p className="text-xs text-app-muted">{STATUS[d.candidate.status] ?? d.candidate.status}{d.candidate.decision_note ? ` — ${d.candidate.decision_note}` : ""}</p>}
        </div>)}
    </Dialog>
  );
}

export function DuplicatesView() {
  const inv = useInvalidateCrm(); const { scope } = useScope(); const [tab, setTab] = useState<Tab>("pending"); const [openId, setOpenId] = useState<string | null>(null);
  const sum = useQuery({ queryKey: ["leads", "dup-summary", scope], queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_duplicate_summary", { p_scope: scope })) as Summary });
  const list = useQuery({ queryKey: ["leads", "dup-list", tab, scope], queryFn: async () => {
    const sb = supabaseBrowser();
    return unwrap(tab === "repeat" ? await sb.rpc("crm_repeat_enquiries", { p_scope: scope, p_limit: 100, p_offset: 0 }) : await sb.rpc("crm_duplicate_list", { p_tab: tab, p_scope: scope, p_limit: 100, p_offset: 0 })) as { total: number; items: any[] };
  } });
  const done = () => { setOpenId(null); inv(); sum.refetch(); list.refetch(); };
  return (
    <div className="space-y-4">
      <PageHeader title="Duplicate Review" description="Technical retries are ignored automatically and repeat enquiries stay on the same student. Only possible duplicates that need a human decision wait here — nothing is merged automatically." />
      <div role="tablist" aria-label="Duplicate review sections" className="flex flex-wrap gap-2">
        {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition ${tab === t.id ? "border-brand-yellow bg-brand-yellow text-brand-charcoal" : "border-app-border bg-white hover:bg-slate-50"}`}>
          {t.label}<span className="rounded-full bg-black/10 px-1.5 text-[11px]" data-testid={`dup-count-${t.id}`}>{sum.data ? t.count(sum.data) : "–"}</span></button>)}
        {!!sum.data?.snoozed && <span className="self-center text-xs text-app-muted">{sum.data.snoozed} snoozed (review later)</span>}
      </div>
      {list.isLoading ? <Skeleton className="h-40" /> : list.error ? <ErrorState message={(list.error as Error).message} onRetry={() => list.refetch()} /> : !list.data?.items.length ? <EmptyState title="Nothing here" description={tab === "pending" ? "Matches that need a human decision appear here." : "No records in this section yet."} /> :
        tab === "repeat" ? (
          <Card className="overflow-x-auto p-0"><table className="w-full text-sm"><thead className="bg-slate-50 text-left text-xs text-app-muted"><tr><th className="p-2">Student</th><th className="p-2">Enquired for</th><th className="p-2">Channel</th><th className="p-2">Type</th><th className="p-2">Received</th><th className="p-2">Counsellor</th><th className="p-2">Counted</th></tr></thead>
            <tbody>{list.data.items.map((r) => <tr key={r.enquiry_id} className="border-t border-app-border"><td className="p-2"><Link href={`/admin/leads/${r.lead_id}`} className="font-semibold hover:text-brand-accent">{r.full_name}</Link><div className="text-[11px] text-app-muted">{r.lead_code} · {formatPhone(r.mobile)}</div></td>
              <td className="p-2">{r.programme ?? "—"}{r.first_programme && r.programme && r.first_programme.toLowerCase() !== r.programme.toLowerCase() && <div className="text-[11px] text-app-muted">first: {r.first_programme}</div>}</td><td className="p-2">{r.channel}</td><td className="p-2">{String(r.enquiry_type ?? "—").replace(/_/g, " ")}</td><td className="p-2">{fmtDateTimeY(r.received_at)}<div className="text-[11px] text-app-muted">{relativeTime(r.received_at)}</div></td><td className="p-2">{r.assigned_name ?? "Unassigned"}</td>
              <td className="p-2">{r.kind === "RAPID_REPEAT" ? <Badge tone="neutral">Double submit — not counted</Badge> : <Badge tone="ok">Repeat enquiry</Badge>}</td></tr>)}</tbody></table></Card>
        ) : list.data.items.map((d) => (
          <Card key={d.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-center gap-2"><Badge tone={CATEGORY[d.category]?.tone ?? "neutral"}>{CATEGORY[d.category]?.label ?? d.category}</Badge>
              <span className="text-xs text-app-muted">{d.match_fields.map((f: string) => FIELD[f] ?? f).join(" + ")}{d.score != null ? ` · name similarity ${Math.round(d.score * 100)}%` : ""}</span>
              {d.status !== "OPEN" && <Badge tone="neutral">{STATUS[d.status] ?? d.status}</Badge>}{d.snoozed_until && new Date(d.snoozed_until) > new Date() && <Badge tone="neutral">Snoozed</Badge>}{d.shared_guardian && <Badge tone="info">Shared guardian contact</Badge>}</div>
            <div className="grid gap-2 text-sm md:grid-cols-2"><div><span className="font-semibold">{d.a.full_name}</span> <span className="text-xs text-app-muted">{formatPhone(d.a.mobile)} · {d.a.programme ?? "—"}</span></div><div><span className="font-semibold">{d.b.full_name}</span> <span className="text-xs text-app-muted">{formatPhone(d.b.mobile)} · {d.b.programme ?? "—"}</span></div></div>
            <div className="flex items-center justify-between gap-2"><span className="text-xs text-app-muted">{d.reviewed_at ? `Reviewed ${relativeTime(d.reviewed_at)}${d.reviewed_by ? ` by ${d.reviewed_by}` : ""}` : `Detected ${relativeTime(d.created_at)}`}</span>
              <Button variant={d.status === "OPEN" ? "primary" : "secondary"} onClick={() => setOpenId(d.id)}>{d.status === "OPEN" ? "Review" : "View"}</Button></div>
          </Card>))}
      {openId && <ReviewDialog id={openId} onClose={() => setOpenId(null)} onDone={done} />}
    </div>
  );
}
