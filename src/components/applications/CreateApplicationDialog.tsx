"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, Download, FileText, Globe, Laptop, Printer, Search } from "lucide-react";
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
function LeadPicker({ onPick, role }: { onPick: (l: PickedLead) => void; role: "ADMIN" | "COUNSELLOR" }) {
  const { scope } = useScope(); const router = useRouter();
  const [q, setQ] = useState(""); const [dq, setDq] = useState("");
  useEffect(() => { const t = setTimeout(() => setDq(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const res = useQuery({
    queryKey: ["leads", "app-picker", scope, dq], enabled: dq.length >= 2,
    queryFn: async () => {
      const term = dq.replace(/[%,()]/g, " ");
      const { data, error } = await withScope(supabaseBrowser().from("leads").select("id, lead_code, full_name, mobile, programme, stage, is_synthetic, applications(id, reference_number, app_status)").is("deleted_at", null)
        .or(`full_name.ilike.%${term}%,mobile.ilike.%${term}%,lead_code.ilike.%${term}%,email.ilike.%${term}%`), scope).order("created_at", { ascending: false }).limit(8);
      if (error) throw new Error(error.message); return data as unknown as Res[];
    },
  });
  return (
    <div className="space-y-3">
      <div className="relative"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-app-muted" /><Input autoFocus className="pl-9" placeholder="Search by name, mobile, lead ID or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search student leads" /></div>
      {dq.length < 2 ? <p className="text-xs text-app-muted">Type at least two characters. {role === "COUNSELLOR" ? "Only leads assigned to you are listed." : "Applications are created for existing leads, so no duplicate student profile is made."}</p>
        : res.isLoading ? <div className="flex justify-center py-6"><Spinner /></div> : !res.data?.length ? <p className="rounded-lg bg-slate-50 p-3 text-sm text-app-muted">No matching lead{role === "COUNSELLOR" ? " assigned to you" : ""}. Add the student as a lead first.</p>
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

function OptionCard({ icon, title: t, text, button, onClick, loading, primary }: { icon: React.ReactNode; title: string; text: string; button: string; onClick: () => void; loading?: boolean; primary?: boolean }) {
  return <div className={cn("flex flex-col rounded-xl border bg-white p-4 transition hover:shadow-md", primary ? "border-brand-orange/60" : "border-app-border")}>
    <span className={cn("mb-3 grid h-10 w-10 place-items-center rounded-lg", primary ? "bg-orange-50 text-brand-orange" : "bg-slate-100 text-brand-charcoal")}>{icon}</span>
    <h3 className="text-sm font-bold">{t}</h3><p className="mt-1 flex-1 text-xs text-app-muted">{text}</p>
    <Button className="mt-4 w-full" variant={primary ? "primary" : "secondary"} loading={loading} onClick={onClick}>{button}</Button></div>;
}

/**
 * "Create admission application": choose how it will be completed. From the Applications page a lead is picked first; from a lead page it is already known.
 * Downloading the blank form never creates anything; the offline tracking record is created only when the user asks for it.
 */
export function CreateApplicationDialog({ open, onOpenChange, role, lead: preset }: { open: boolean; onOpenChange: (o: boolean) => void; role: "ADMIN" | "COUNSELLOR"; lead?: PickedLead }) {
  const router = useRouter(); const { toast } = useToast(); const inv = useInvalidateCrm();
  const [picked, setPicked] = useState<PickedLead | undefined>(preset); const [busy, setBusy] = useState<"ONLINE" | "OFFLINE" | null>(null);
  const [offline, setOffline] = useState<{ id: string; reference_number: string } | null>(null); const [downloaded, setDownloaded] = useState(false);
  useEffect(() => { if (open) { setPicked(preset); setOffline(null); setDownloaded(false); setBusy(null); } }, [open, preset]);
  const lead = picked ?? preset;
  const create = async (method: "ONLINE" | "OFFLINE") => {
    if (!lead) return; setBusy(method);
    try {
      const r = await api<{ id: string; reference_number: string; existing: boolean; method: string }>("/api/applications", "POST", { lead_id: lead.id, method }); inv();
      if (method === "ONLINE" || r.existing) { onOpenChange(false); if (r.existing) toast("info", `${r.reference_number} already exists for this student — opening it.`); router.push(appHref(role, r.id)); }
      else setOffline({ id: r.id, reference_number: r.reference_number });
    } catch (e) { toast("error", (e as Error).message); } finally { setBusy(null); }
  };
  const download = () => { const a = document.createElement("a"); a.href = "/api/applications/template"; a.download = ""; document.body.appendChild(a); a.click(); a.remove(); setDownloaded(true); };
  const title = offline ? "Offline application created" : "Create admission application";
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={offline ? undefined : lead ? undefined : "Select the student first."} className="max-w-2xl">
      {offline ? (
        <div className="space-y-4 text-sm">
          <div className="rounded-xl bg-green-50 p-4"><p className="flex items-center gap-2 font-semibold text-ok"><Check className="h-4 w-4" />Tracking record created for {lead?.full_name}</p><p className="mt-2 text-xs text-app-muted">Application reference</p><p className="font-mono text-lg font-extrabold tracking-wide">{offline.reference_number}</p></div>
          <ol className="list-decimal space-y-1 pl-5 text-xs text-app-muted"><li>Download the blank form, or the form pre-filled with this student&apos;s CRM details, from the application page.</li><li>Print it, or fill it on screen, and have the student sign.</li><li>Write <b>{offline.reference_number}</b> in the Application No. box if it is blank.</li><li>Scan or photograph the completed form (PDF, JPG or PNG, up to 4 MB) and upload it on the application page. Its status then moves to <b>Form received</b>.</li></ol>
          <div className="flex flex-wrap justify-end gap-2"><Button onClick={() => onOpenChange(false)}>Close</Button><Button variant="primary" onClick={() => { onOpenChange(false); router.push(appHref(role, offline.id)); }}>Open application</Button></div>
        </div>
      ) : !lead ? <LeadPicker role={role} onPick={setPicked} /> : (
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm"><span className="min-w-0 truncate"><b>{lead.full_name}</b>{lead.lead_code && <span className="ml-2 font-mono text-xs text-app-muted">{lead.lead_code}</span>}{lead.is_synthetic && <Badge tone="orange" className="ml-2">TEST</Badge>}</span>
            {!preset && <button className="flex items-center gap-1 text-xs font-semibold text-brand-orange" onClick={() => setPicked(undefined)}><ArrowLeft className="h-3 w-3" />Change</button>}</div>
          <p className="text-sm text-app-muted">Choose how you would like to complete the student&apos;s application.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <OptionCard primary icon={<Laptop className="h-5 w-5" />} title="Fill online" text="Complete the digital application, upload documents and generate a university-branded PDF." button="Continue online" loading={busy === "ONLINE"} onClick={() => create("ONLINE")} />
            <OptionCard icon={<Printer className="h-5 w-5" />} title="Fill offline" text="Download the SRU fillable application form, complete it offline and upload the completed copy later." button="Download application form" onClick={download} />
          </div>
          {downloaded && (
            <div className="rounded-xl border border-app-border bg-orange-50/40 p-4"><p className="flex items-center gap-2 text-sm font-semibold"><Download className="h-4 w-4 text-brand-orange" />The blank form was downloaded</p>
              <p className="mt-1 text-xs text-app-muted">Downloading alone does not create an application. Create an offline tracking record to get an application number and to upload the completed copy against {lead.full_name}.</p>
              <div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="primary" loading={busy === "OFFLINE"} onClick={() => create("OFFLINE")}><FileText className="h-4 w-4" />Create offline tracking record</Button><Button size="sm" onClick={() => onOpenChange(false)}>Not now</Button></div></div>
          )}
          <p className="flex items-center gap-1.5 text-[11px] text-app-muted"><Globe className="h-3 w-3" />Student details already in the CRM are pre-filled; nothing is overwritten and no declaration or consent is pre-selected.</p>
        </div>
      )}
    </Dialog>
  );
}
