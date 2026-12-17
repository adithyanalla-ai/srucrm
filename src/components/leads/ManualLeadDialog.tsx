"use client";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { Dialog } from "@/components/ui/overlay";
import { Button, Field, Input, Select } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { api, useInvalidateCrm } from "@/hooks/useLeadActions";
import { manualLeadSchema } from "@/lib/schemas";
import { INDIAN_STATES, LANGUAGES, PROGRAMMES } from "@/lib/constants";
import { normaliseIndianMobile } from "@/lib/phone";
import { useDirectory } from "@/hooks/useData";
import type { z } from "zod";

type V = z.infer<typeof manualLeadSchema>;
export function ManualLeadDialog({ open, onOpenChange, admin }: { open: boolean; onOpenChange: (o: boolean) => void; admin: boolean }) {
  const { register, handleSubmit, reset, setError, formState: { errors } } = useForm<V>({ resolver: zodResolver(manualLeadSchema), defaultValues: { consent: false, priority: "MEDIUM" } });
  const { toast } = useToast(); const inv = useInvalidateCrm(); const router = useRouter(); const { data: dir } = useDirectory();
  const m = useMutation({
    mutationFn: (v: V) => api<{ lead_id: string; duplicate: boolean; match_reason?: string }>("/api/leads/manual", "POST", v),
    onSuccess: (r) => { inv(); toast("success", r.duplicate ? "That student already exists — the enquiry was added to the existing lead." : "Lead created"); reset(); onOpenChange(false); router.push(`/${admin ? "admin" : "counsellor"}/leads/${r.lead_id}`); },
    onError: (e: Error) => toast("error", e.message),
  });
  const submit = (v: V) => { const mob = normaliseIndianMobile(v.mobile); if (!mob) return setError("mobile", { message: "Enter a valid 10-digit Indian mobile number" }); m.mutate({ ...v, mobile: mob, email: v.email || undefined }); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add lead manually" description="Only add students who have agreed to be contacted by the university." className="max-w-xl">
      <form onSubmit={handleSubmit(submit)} className="grid grid-cols-1 gap-3 sm:grid-cols-2" noValidate>
        <Field label="Student name *" error={errors.full_name?.message}><Input {...register("full_name")} autoComplete="off" /></Field>
        <Field label="Mobile *" error={errors.mobile?.message}><Input {...register("mobile")} inputMode="tel" placeholder="98765 43210" /></Field>
        <Field label="Email" error={errors.email?.message}><Input {...register("email")} type="email" /></Field>
        <Field label="Programme"><Select {...register("programme")}><option value="">Select…</option>{PROGRAMMES.map((p) => <option key={p}>{p}</option>)}</Select></Field>
        <Field label="State"><Select {...register("state")}><option value="">Select…</option>{INDIAN_STATES.map((p) => <option key={p}>{p}</option>)}</Select></Field>
        <Field label="District / city"><Input {...register("district")} /></Field>
        <Field label="Qualification"><Input {...register("qualification")} placeholder="e.g. 12th (PCM)" /></Field>
        <Field label="Language"><Select {...register("preferred_language")}><option value="">Select…</option>{LANGUAGES.map((p) => <option key={p}>{p}</option>)}</Select></Field>
        <Field label="Where did this lead come from?"><Input {...register("source_note")} placeholder="Walk-in, school visit, referral…" /></Field>
        {admin && <Field label="Assign to"><Select {...register("assign_to")}><option value="">Leave unassigned</option>{(dir ?? []).filter((d) => d.role === "COUNSELLOR" && d.is_active).map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}</Select></Field>}
        <label className="col-span-full flex items-start gap-2 rounded-lg bg-slate-50 p-2.5 text-xs"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[#FFC914]" {...register("consent")} /><span>The student (or parent) has agreed to be contacted about SRU admissions.{errors.consent && <span className="block text-danger">{errors.consent.message ?? "Consent is required"}</span>}</span></label>
        <div className="col-span-full flex justify-end gap-2"><Button type="button" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" variant="primary" loading={m.isPending}>Create lead</Button></div>
      </form>
    </Dialog>
  );
}
