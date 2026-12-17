"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Download, FileDown, FilePenLine, FileText, Search, UserPlus, UserSearch } from "lucide-react";
import { Dialog } from "@/components/ui/overlay";
import { Badge } from "@/components/ui/badges";
import { Button, Input, Spinner } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useScope, withScope } from "@/hooks/useScope";
import { APP_STATUS_LABEL } from "@/lib/applications/template";
import { appHref } from "@/hooks/useApplications";
import { cn, formatPhone } from "@/lib/utils";

export interface PickedLead { id: string; full_name: string; lead_code?: string; mobile?: string | null; programme?: string | null; is_synthetic?: boolean }
type Res = PickedLead & { stage: string; applications: { id: string; reference_number: string | null; app_status: string | null }[] | { id: string; reference_number: string | null; app_status: string | null } | null };
const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x);

/** Search an existing student lead (never creates a new student profile). Counsellors only ever see their own leads (row-level security). */
export function LeadPicker({ onPick, role }: { onPick: (l: PickedLead) => void; role: "ADMIN" | "COUNSELLOR" }) {
  const { scope } = useScope(); const router = useRouter();
  const [q, setQ] = useState(""); const [dq, setDq] = useState("");
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const res = useQuery({
    queryKey: ["leads", "app-picker", scope, dq], enabled: dq.length >= 2,
    queryFn: async () => {
      const term = dq.replace(/[%,()*]/g, " ").trim(); const digits = term.replace(/\D/g, "");
      const phone = digits.length >= 4 && digits.length >= term.replace(/[\s+()-]/g, "").length ? `,mobile.ilike.%${digits.slice(-10)}%` : "";
      const { data, error } = await withScope(supabaseBrowser().from("leads").select("id, lead_code, full_name, mobile, programme, stage, is_synthetic, applications(id, reference_number, app_status)").is("deleted_at", null)
        .or(`full_name.ilike.%${term}%,mobile.ilike.%${term}%,lead_code.ilike.%${term}%,email.ilike.%${term}%${phone}`), scope).order("created_at", { ascending: false }).limit(8);
      if (error) throw new Error(error.message); return data as unknown as Res[];
    },
  });
  return (
    <div className="space-y-3">
      <div className="relative"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-app-muted" /><Input autoFocus className="pl-9" placeholder="Search by name, mobile, lead ID or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search student leads" /></div>
      {dq.length < 2 ? <p className="text-xs text-app-muted">Type at least two characters. {role === "COUNSELLOR" ? "Only students assigned to you are listed." : "Existing students are matched here, so no duplicate profile is made."}</p>
        : res.isLoading ? <div className="flex justify-center py-6"><Spinner /></div> : !res.data?.length ? <p className="rounded-lg bg-slate-50 p-3 text-sm text-app-muted">No matching lead{role === "COUNSELLOR" ? " assigned to you" : ""}. Go back and choose “New student” to register them.</p>
        : <ul className="max-h-72 divide-y divide-app-border overflow-y-auto rounded-lg border border-app-border">
          {res.data.map((l) => { const ap = one(l.applications); const has = !!ap?.app_status;
            return <li key={l.id} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0"><p className="truncate text-sm font-semibold">{l.full_name}{l.is_synthetic && <Badge tone="orange" className="ml-2">TEST</Badge>}</p><p className="truncate text-xs text-app-muted"><span className="font-mono">{l.lead_code}</span> · {l.mobile ? formatPhone(l.mobile) : "no mobile"} · {l.programme ?? "programme not set"}</p></div>
              {has ? <Button size="sm" onClick={() => router.push(appHref(role, ap!.id))}>Open {ap!.reference_number} <Badge tone="info">{APP_STATUS_LABEL[ap!.app_status!]}</Badge></Button> : <Button size="sm" variant="primary" onClick={() => onPick(l)}>Select</Button>}
            </li>; })}
        </ul>}
    </div>
  );
}

export function OptionCard({ icon, title: t, text, button, onClick, loading, primary }: { icon: React.ReactNode; title: string; text: string; button: string; onClick: () => void; loading?: boolean; primary?: boolean }) {
  return <div className={cn("flex flex-col rounded-xl border bg-white p-4 transition hover:shadow-md", primary ? "border-brand-orange/60" : "border-app-border")}>
    <span className={cn("mb-3 grid h-10 w-10 place-items-center rounded-lg", primary ? "bg-orange-50 text-brand-orange" : "bg-slate-100 text-brand-charcoal")}>{icon}</span>
    <h3 className="text-sm font-bold">{t}</h3><p className="mt-1 flex-1 text-xs text-app-muted">{text}</p>
    <Button className="mt-4 w-full" variant={primary ? "primary" : "secondary"} loading={loading} onClick={onClick}>{button}</Button></div>;
}

const BLANK = "/api/applications/template";
function triggerDownload(href: string) { const a = document.createElement("a"); a.href = href; a.download = ""; document.body.appendChild(a); a.click(); a.remove(); }

/**
 * "Create admission application" — the method is chosen FIRST, before any student is searched for.
 *   Fill online  → existing student (search) or new student (opens the form; nothing is created until the first draft save)
 *   Fill offline → the original fillable form downloads immediately; no student, no record, no statistic
 * From a student's own page the student is already known, so nothing is searched again.
 */
export function CreateApplicationDialog({ open, onOpenChange, role, lead: preset }: { open: boolean; onOpenChange: (o: boolean) => void; role: "ADMIN" | "COUNSELLOR"; lead?: PickedLead }) {
  const router = useRouter(); const { toast } = useToast(); const inv = useInvalidateCrm(); const base = role === "ADMIN" ? "/admin" : "/counsellor";
  type View = "method" | "who" | "existing" | "downloaded" | "tracked";
  const [view, setView] = useState<View>("method"); const [busy, setBusy] = useState<"ONLINE" | "OFFLINE" | null>(null);
  const [tracked, setTracked] = useState<{ id: string; reference_number: string } | null>(null);
  useEffect(() => { if (open) { setView("method"); setBusy(null); setTracked(null); } }, [open]);
  const go = (href: string) => { onOpenChange(false); router.push(href); };

  const createFor = async (lead: PickedLead, method: "ONLINE" | "OFFLINE") => {
    setBusy(method);
    try {
      const r = await api<{ id: string; reference_number: string; existing: boolean }>("/api/applications", "POST", { lead_id: lead.id, method }); inv();
      if (method === "ONLINE" || r.existing) { if (r.existing) toast("info", `${r.reference_number} already exists for this student — opening it.`); go(appHref(role, r.id)); }
      else { setTracked({ id: r.id, reference_number: r.reference_number }); setView("tracked"); }
    } catch (e) { toast("error", (e as Error).message); } finally { setBusy(null); }
  };
  const download = () => { triggerDownload(BLANK); setView("downloaded"); };
  const titles: Record<View, string> = { method: "Create admission application", who: "Fill online", existing: "Find the student", downloaded: "Application form downloaded", tracked: "Offline application created" };
  const desc: Partial<Record<View, string>> = { method: "Choose how you want to complete the application.", who: "Who is this application for?" };
  const back = view === "who" ? "method" : view === "existing" ? "who" : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={titles[view]} description={desc[view]} className="max-w-3xl">
      {back && <button type="button" className="mb-3 flex items-center gap-1 text-xs font-semibold text-brand-orange" onClick={() => setView(back)}><ArrowLeft className="h-3 w-3" />Back</button>}

      {view === "method" && (
        <div className="space-y-3">
          {preset && <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm">Application for <b>{preset.full_name}</b>{preset.lead_code && <span className="ml-2 font-mono text-xs text-app-muted">{preset.lead_code}</span>}{preset.is_synthetic && <Badge tone="orange" className="ml-2">TEST</Badge>}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <OptionCard primary icon={<FilePenLine className="h-5 w-5" />} title="Fill online" text="Complete the application digitally and generate the university-branded application PDF." button="Continue online" loading={busy === "ONLINE"}
              onClick={() => (preset ? createFor(preset, "ONLINE") : setView("who"))} />
            <OptionCard icon={<FileDown className="h-5 w-5" />} title="Fill offline" text="Download the university application form and complete it manually or digitally offline." button="Download form" onClick={download} />
          </div>
        </div>
      )}

      {view === "who" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <OptionCard icon={<UserSearch className="h-5 w-5" />} title="Existing student" text="Find a student already in the CRM. Their details are pre-filled and an existing draft is resumed." button="Search students" onClick={() => setView("existing")} />
          <OptionCard primary icon={<UserPlus className="h-5 w-5" />} title="New student" text="Open the form straight away. The student is added to the CRM only when you save the first draft." button="Start new application" onClick={() => go(`${base}/applications/new`)} />
        </div>
      )}

      {view === "existing" && <LeadPicker role={role} onPick={(l) => createFor(l, "ONLINE")} />}

      {view === "downloaded" && (
        <div className="space-y-4">
          <div className="rounded-xl bg-green-50 p-4"><p className="flex items-center gap-2 text-sm font-semibold text-ok"><Check className="h-4 w-4" />The blank application form was downloaded</p>
            <p className="mt-1 text-xs text-app-muted">Downloading creates no student and no application. When the completed form comes back, record it with <b>Upload completed application</b> on the Applications page.</p></div>
          {preset && (
            <div className="rounded-xl border border-app-border p-4"><p className="text-sm font-semibold">For {preset.full_name}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => triggerDownload(`/api/applications/prefilled?lead_id=${preset.id}`)}><FileText className="h-4 w-4" />Download pre-filled PDF</Button>
                <Button size="sm" variant="primary" loading={busy === "OFFLINE"} onClick={() => createFor(preset, "OFFLINE")}>Track this offline application</Button></div>
              <p className="mt-2 text-[11px] text-app-muted">Tracking gives the student an application number so the completed form can be uploaded against them.</p></div>
          )}
          <div className="flex justify-end gap-2"><Button onClick={download}><Download className="h-4 w-4" />Download again</Button><Button variant="primary" onClick={() => onOpenChange(false)}>Done</Button></div>
        </div>
      )}

      {view === "tracked" && tracked && (
        <div className="space-y-4 text-sm">
          <div className="rounded-xl bg-green-50 p-4"><p className="flex items-center gap-2 font-semibold text-ok"><Check className="h-4 w-4" />Tracking record created{preset ? ` for ${preset.full_name}` : ""}</p><p className="mt-2 text-xs text-app-muted">Application reference</p><p className="font-mono text-lg font-extrabold tracking-wide">{tracked.reference_number}</p></div>
          <ol className="list-decimal space-y-1 pl-5 text-xs text-app-muted"><li>Complete the form (blank or pre-filled) and have the student sign.</li><li>Write <b>{tracked.reference_number}</b> in the Application No. box if it is blank.</li><li>Upload the scanned or photographed form (PDF, JPG or PNG, up to 4 MB) on the application page. Its status then becomes <b>Form received</b>.</li></ol>
          <div className="flex flex-wrap justify-end gap-2"><Button onClick={() => onOpenChange(false)}>Close</Button><Button variant="primary" onClick={() => go(appHref(role, tracked.id))}>Open application</Button></div>
        </div>
      )}
    </Dialog>
  );
}
