"use client";
import { useRef, useState } from "react";
import { CheckCircle2, Download, FileText, History, Loader2, RefreshCw, ShieldCheck, Upload, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badges";
import { Button } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, ApiFail, useInvalidateCrm } from "@/hooks/useLeadActions";
import { useApplicationDocs, type AppDoc } from "@/hooks/useApplications";
import { ALLOWED_MIME, COMPLETED_FORM_KIND, DOC_KINDS, DOC_LABEL, MAX_UPLOAD_BYTES } from "@/lib/applications/template";
import { fmtDateTime } from "@/lib/utils";

const TONE = { PENDING: "warn", VERIFIED: "ok", REJECTED: "danger" } as const;
const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** XMLHttpRequest (not fetch) so the browser can report real upload progress. */
export function uploadApplicationFile(appId: string, kind: string, file: File, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const fd = new FormData(); fd.append("kind", kind); fd.append("file", file);
    const x = new XMLHttpRequest(); x.open("POST", `/api/applications/${appId}/documents`);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    x.onload = () => { let j: { ok?: boolean; message?: string } = {}; try { j = JSON.parse(x.responseText); } catch { /* not json */ } if (x.status >= 200 && x.status < 300 && j.ok) resolve(); else reject(new ApiFail(j.message || `Upload failed (${x.status})`, undefined, x.status)); };
    x.onerror = () => reject(new ApiFail("Network error — the file was not uploaded.", "network")); x.send(fd);
  });
}

function Row({ appId, kind, label, hint, docs, canUpload, admin }: { appId: string; kind: string; label: string; hint?: string; docs: AppDoc[]; canUpload: boolean; admin: boolean }) {
  const input = useRef<HTMLInputElement>(null); const { toast } = useToast(); const inv = useInvalidateCrm();
  const [pct, setPct] = useState<number | null>(null); const [open, setOpen] = useState(false);
  const mine = docs.filter((d) => d.kind === kind); const current = mine.filter((d) => d.is_current); const old = mine.filter((d) => !d.is_current);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (!(ALLOWED_MIME as readonly string[]).includes(f.type)) { toast("error", "Only PDF, JPG and PNG files are accepted."); return; }
    if (f.size > MAX_UPLOAD_BYTES) { toast("error", "Files must be 4 MB or smaller."); return; }
    setPct(0); try { await uploadApplicationFile(appId, kind, f, setPct); toast("success", `${label} uploaded`); inv(); } catch (e) { toast("error", (e as Error).message); } finally { setPct(null); if (input.current) input.current.value = ""; }
  };
  const review = async (d: AppDoc, status: "VERIFIED" | "REJECTED" | "PENDING") => {
    const note = status === "REJECTED" ? window.prompt("Reason for rejecting this document (shown to the counsellor):") ?? undefined : undefined;
    if (status === "REJECTED" && note === undefined) return;
    try { await api(`/api/applications/${appId}/documents/${d.id}/review`, "POST", { status, note }); inv(); } catch (e) { toast("error", (e as Error).message); }
  };
  return (
    <li className="rounded-lg border border-app-border bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0"><p className="text-sm font-semibold">{label}</p>{hint && <p className="text-[11px] text-app-muted">{hint}</p>}</div>
        {canUpload && <><input ref={input} type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png" onChange={(e) => pick(e.target.files?.[0])} aria-label={`Choose file for ${label}`} />
          <Button size="sm" disabled={pct !== null} onClick={() => input.current?.click()}>{pct !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : current.length ? <RefreshCw className="h-4 w-4" /> : <Upload className="h-4 w-4" />}{pct !== null ? `${pct}%` : current.length ? "Replace" : "Upload"}</Button></>}
      </div>
      {pct !== null && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className="h-full bg-brand-gradient transition-all" style={{ width: `${pct}%` }} /></div>}
      {current.map((d) => (
        <div key={d.id} className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-1.5 text-xs">
          <span className="flex min-w-0 items-center gap-1.5"><FileText className="h-3.5 w-3.5 shrink-0 text-app-muted" /><span className="truncate">{d.file_name}</span><span className="text-app-muted">· v{d.version} · {kb(d.size_bytes)} · {fmtDateTime(d.uploaded_at)}</span></span>
          <span className="flex items-center gap-1.5"><Badge tone={TONE[d.status]}>{d.status === "PENDING" ? "Pending verification" : d.status === "VERIFIED" ? "Verified" : "Rejected"}</Badge>
            <a className="rounded p-1 text-app-muted hover:bg-white hover:text-brand-orange" href={`/api/applications/${appId}/documents/${d.id}`} aria-label={`Download ${label}`} title="Download (secure, short-lived link)"><Download className="h-4 w-4" /></a>
            {admin && <><button className="rounded p-1 text-ok hover:bg-white" title="Verify" aria-label={`Verify ${label}`} onClick={() => review(d, "VERIFIED")}><CheckCircle2 className="h-4 w-4" /></button><button className="rounded p-1 text-danger hover:bg-white" title="Reject" aria-label={`Reject ${label}`} onClick={() => review(d, "REJECTED")}><XCircle className="h-4 w-4" /></button></>}</span>
          {d.status_note && <p className="w-full text-[11px] text-danger">Note: {d.status_note}</p>}
        </div>
      ))}
      {old.length > 0 && <><button className="mt-1.5 flex items-center gap-1 text-[11px] font-semibold text-app-muted hover:text-brand-orange" onClick={() => setOpen(!open)}><History className="h-3 w-3" />{old.length} earlier version{old.length === 1 ? "" : "s"}</button>
        {open && <ul className="mt-1 space-y-1">{old.map((d) => <li key={d.id} className="flex items-center justify-between rounded bg-slate-50/60 px-2 py-1 text-[11px] text-app-muted"><span>v{d.version} · {d.file_name} · replaced {d.superseded_at ? fmtDateTime(d.superseded_at) : ""}</span><a className="hover:text-brand-orange" href={`/api/applications/${appId}/documents/${d.id}`}><Download className="h-3.5 w-3.5" /></a></li>)}</ul>}</>}
    </li>
  );
}

/** Document checklist (Section 08 of the form). Files go to a private bucket; links are short-lived signed URLs issued after an access check. */
export function ApplicationDocuments({ appId, canUpload, admin, offline }: { appId: string; canUpload: boolean; admin: boolean; offline?: boolean }) {
  const q = useApplicationDocs(appId); const docs = q.data ?? [];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-[11px] text-app-muted"><ShieldCheck className="h-3.5 w-3.5 text-ok" />PDF, JPG or PNG · up to 4 MB each · stored privately · only the assigned counsellor and administrators can open them</div>
      {q.isLoading ? <p className="text-sm text-app-muted">Loading documents…</p> : q.error ? <p className="text-sm text-danger">{(q.error as Error).message}</p> : (
        <ul className="space-y-2">
          {offline && <Row appId={appId} kind={COMPLETED_FORM_KIND} label={DOC_LABEL[COMPLETED_FORM_KIND]} hint="Scan or photograph the signed form." docs={docs} canUpload={canUpload} admin={admin} />}
          {DOC_KINDS.map((d) => <Row key={d.kind} appId={appId} kind={d.kind} label={d.label} hint={"hint" in d ? d.hint : undefined} docs={docs} canUpload={canUpload} admin={admin} />)}
        </ul>
      )}
    </div>
  );
}
