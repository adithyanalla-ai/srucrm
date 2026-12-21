"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap, useDirectory } from "@/hooks/useData";
import { useToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/overlay";
import { Badge } from "@/components/ui/badges";
import { Button, Field, Input, Select, Textarea } from "@/components/ui/primitives";
import { LeadId } from "@/components/ui/LeadId";
import { useSocialAction, useSocialTemplates, type SocialConversation } from "@/hooks/useSocial";

type Contact = { full_name: string; mobile: string; email: string; programme: string; qualification: string; city: string; state: string };

export function ConvertDialog({ c, role, initial, onClose }: { c: SocialConversation; role: "ADMIN" | "COUNSELLOR"; initial: Contact; onClose: () => void }) {
  const act = useSocialAction(); const { toast } = useToast(); const dir = useDirectory(); const [f, setF] = useState(initial); const [to, setTo] = useState("");
  const cand = useQuery({ queryKey: ["social-conversations", "candidates", c.id, f.mobile], retry: false, queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_social_match_candidates", { p_conv: c.id })) as any[] });
  const set = (k: keyof Contact) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const go = () => act.mutate({ action: "convert", conversation_id: c.id, details: Object.fromEntries(Object.entries(f).filter(([, v]) => v.trim())), ...(role === "ADMIN" && to ? { assign_to: to } : {}) }, { onSuccess: (r: any) => { toast("success", r.matched ? "Linked to the existing student record" : r.flagged_for_review ? "Lead created — flagged for Duplicate Review" : "Lead created"); onClose(); } });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Create lead from conversation" description="Uses the normal lead workflow: duplicate detection, an immutable Lead ID and assignment. A valid mobile number is required." className="max-w-lg">
      {!!cand.data?.length && <div className="mb-3 rounded-lg border border-brand-yellow bg-brand-cream p-2 text-xs"><p className="font-semibold">A student with this mobile already exists — converting links to them instead of creating a duplicate:</p>{cand.data.map((l: any) => <p key={l.id}><LeadId code={l.lead_code} /> {l.full_name}</p>)}</div>}
      <div className="grid gap-3 sm:grid-cols-2"><Field label="Full name"><Input value={f.full_name} onChange={set("full_name")} /></Field><Field label="Mobile (10 digits)"><Input value={f.mobile} inputMode="tel" onChange={set("mobile")} /></Field><Field label="Email"><Input value={f.email} onChange={set("email")} /></Field><Field label="Programme"><Input value={f.programme} onChange={set("programme")} /></Field><Field label="Qualification"><Input value={f.qualification} onChange={set("qualification")} /></Field><Field label="City"><Input value={f.city} onChange={set("city")} /></Field><Field label="State"><Input value={f.state} onChange={set("state")} /></Field>
        {role === "ADMIN" && !c.assigned_to && <Field label="Counsellor" hint="Leave empty for automatic assignment"><Select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Automatic</option>{dir.data?.filter((u) => u.role === "COUNSELLOR" && u.is_active).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</Select></Field>}</div>
      <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={act.isPending} onClick={go}>Create lead</Button></div>
    </Dialog>
  );
}

export function LinkDialog({ c, onClose }: { c: SocialConversation; onClose: () => void }) {
  const act = useSocialAction(); const { toast } = useToast(); const [q, setQ] = useState("");
  const s = q.trim().replace(/[%,()*]/g, " ");
  const res = useQuery({ queryKey: ["leads", "social-link", s], enabled: s.length >= 3, queryFn: async () => unwrap(await supabaseBrowser().from("leads").select("id, lead_code, full_name, mobile, programme, is_synthetic").is("merged_into", null).eq("is_synthetic", c.is_test).or(`full_name.ilike.%${s}%,mobile.ilike.%${s}%,lead_code.ilike.%${s}%`).limit(8)) as any[] });
  const link = (id: string) => act.mutate({ action: "link_lead", conversation_id: c.id, lead_id: id }, { onSuccess: () => { toast("success", "Conversation linked to the lead"); onClose(); } });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Link an existing lead" description="Search by name, mobile number or Lead ID. The link is permanent." className="max-w-md">
      <Input aria-label="Search leads" autoFocus placeholder="Name, mobile or Lead ID (3+ characters)" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="mt-3 max-h-64 divide-y divide-app-border overflow-y-auto">{res.data?.map((l) => <li key={l.id} className="flex items-center justify-between gap-2 py-2"><span className="min-w-0 text-sm"><LeadId code={l.lead_code} className="mr-1" /><span className="font-semibold">{l.full_name}</span><span className="block text-xs text-app-muted">{l.mobile} {l.programme ? `· ${l.programme}` : ""}</span></span><Button size="sm" loading={act.isPending} onClick={() => link(l.id)}>Link</Button></li>)}{s.length >= 3 && !res.isLoading && !res.data?.length && <li className="py-3 text-sm text-app-muted">No matching lead you can access.</li>}</ul>
    </Dialog>
  );
}

export function AssignDialog({ c, onClose }: { c: SocialConversation; onClose: () => void }) {
  const act = useSocialAction(); const { toast } = useToast(); const dir = useDirectory(); const [to, setTo] = useState(c.assigned_to ?? "");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={c.assigned_to ? "Reassign conversation" : "Assign conversation"} description="The counsellor is notified and can then see and reply to this conversation." className="max-w-sm">
      <Select aria-label="Counsellor" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a counsellor…</option>{dir.data?.filter((u) => u.role === "COUNSELLOR" && u.is_active).map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</Select>
      <div className="mt-4 flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!to} loading={act.isPending} onClick={() => act.mutate({ action: "assign", conversation_id: c.id, counsellor_id: to }, { onSuccess: () => { toast("success", "Assigned"); onClose(); } })}>Assign</Button></div>
    </Dialog>
  );
}

const CATS = ["welcome", "admission_enquiry", "programme_info", "fee", "scholarship", "campus_visit", "request_mobile", "counselling_call", "application_assistance", "custom"];
export function TemplatesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const t = useSocialTemplates(); const act = useSocialAction(); const { toast } = useToast(); const [edit, setEdit] = useState<{ id?: string; category: string; title: string; language: string; body: string; is_active: boolean } | null>(null);
  const save = () => edit && act.mutate({ action: "template_save", template: edit.id ? { id: edit.id, title: edit.title, body: edit.body, is_active: edit.is_active } : { category: edit.category, title: edit.title, language: edit.language, body: edit.body, is_active: edit.is_active } }, { onSuccess: () => { toast("success", "Template saved"); setEdit(null); } });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Reply templates" description="Saved replies in English, Telugu and Hindi. They are inserted into the composer and always sent manually — never automatically." className="max-w-2xl">
      {edit ? <div className="space-y-3"><div className="grid gap-3 sm:grid-cols-3"><Field label="Category"><Select disabled={!!edit.id} value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{CATS.map((x) => <option key={x} value={x}>{x.replace(/_/g, " ")}</option>)}</Select></Field><Field label="Language"><Select disabled={!!edit.id} value={edit.language} onChange={(e) => setEdit({ ...edit, language: e.target.value })}><option value="en">English</option><option value="te">Telugu</option><option value="hi">Hindi</option></Select></Field><Field label="Title"><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field></div>
        <Field label="Message" hint="Use {{name}} for the student’s first name."><Textarea rows={5} maxLength={1000} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} />Available to staff</label>
        <div className="flex justify-end gap-2"><Button onClick={() => setEdit(null)}>Back</Button><Button variant="primary" loading={act.isPending} disabled={!edit.title.trim() || !edit.body.trim()} onClick={save}>Save template</Button></div></div>
        : <><div className="mb-2 flex justify-end"><Button size="sm" onClick={() => setEdit({ category: "custom", title: "", language: "en", body: "", is_active: true })}>New template</Button></div>
          <ul className="max-h-[55vh] divide-y divide-app-border overflow-y-auto">{t.data?.map((x) => <li key={x.id} className="flex items-start justify-between gap-2 py-2"><span className="min-w-0 text-sm"><span className="font-semibold">{x.title}</span> <Badge>{x.language.toUpperCase()}</Badge> {!x.is_active && <Badge tone="warn">Off</Badge>}<span className="block text-xs capitalize text-app-muted">{x.category.replace(/_/g, " ")}</span><span className="block truncate text-xs text-slate-600">{x.body}</span></span><Button size="sm" onClick={() => setEdit({ ...x })}>Edit</Button></li>)}</ul></>}
    </Dialog>
  );
}
