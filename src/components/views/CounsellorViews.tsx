"use client";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { useRpc, unwrap } from "@/hooks/useData";
import { api } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { Button, Card, Field, Input, PageHeader } from "@/components/ui/primitives";
import { Stat, StatGrid, QueryBoundary, Section, FunnelViz, useCharts, useRange } from "@/components/dashboard/parts";
import { duration, num, pct } from "@/lib/utils";
import type { Profile } from "@/lib/types";
import { withScope } from "@/hooks/useScope";

export function MyPerformanceView({ userId }: { userId: string }) {
  const r = useRange("30d"); const charts = useCharts(r.args);
  const mine = useQuery({ queryKey: ["performance", "mine", r.args, userId], queryFn: async () => {
    const sb = supabaseBrowser(); const [calls, fus, hist] = await Promise.all([
      withScope(sb.from("call_logs").select(`outcome, called_at, leads${r.scope === "ALL" ? "" : "!inner"}(is_synthetic)`), r.scope, "leads.is_synthetic").eq("counsellor_id", userId).gte("called_at", r.from).lt("called_at", r.to).limit(5000),
      withScope(sb.from("follow_ups").select(`status, completed_at, scheduled_at, leads${r.scope === "ALL" ? "" : "!inner"}(is_synthetic)`), r.scope, "leads.is_synthetic").eq("counsellor_id", userId).limit(5000),
      withScope(sb.from("lead_assignments").select(`assigned_at, first_contact_at, leads${r.scope === "ALL" ? "" : "!inner"}(is_synthetic)`), r.scope, "leads.is_synthetic").eq("assigned_to", userId).gte("assigned_at", r.from).lt("assigned_at", r.to).limit(5000)]);
    const calls_ = unwrap(calls) as any[], fu = unwrap(fus) as any[], as_ = unwrap(hist) as any[];
    const resp = as_.filter((a) => a.first_contact_at).map((a) => (new Date(a.first_contact_at).getTime() - new Date(a.assigned_at).getTime()) / 1000);
    return { attempts: calls_.length, connected: calls_.filter((c) => c.outcome === "CONNECTED").length, assigned: as_.length, avgResp: resp.length ? resp.reduce((a, b) => a + b, 0) / resp.length : null, done: fu.filter((f) => f.status === "COMPLETED" && f.completed_at && f.completed_at >= r.from && f.completed_at < r.to).length, overdue: fu.filter((f) => f.status === "PENDING" && new Date(f.scheduled_at) < new Date()).length };
  } });
  const m = mine.data;
  return (
    <div className="space-y-4"><PageHeader title="My Performance" description={`${r.label}. Only your own activity — other counsellors' numbers are not visible.`} actions={r.ui} />
      <QueryBoundary q={mine}><StatGrid><Stat label="Leads assigned" value={num(m?.assigned)} /><Stat label="Call attempts" value={num(m?.attempts)} /><Stat label="Connected" value={num(m?.connected)} sub={pct(m?.connected ?? 0, m?.attempts ?? 0)} /><Stat label="Avg first response" value={m?.avgResp != null ? duration(Math.round(m.avgResp)) : "—"} /><Stat label="Follow-ups completed" value={num(m?.done)} /><Stat label="Overdue now" value={num(m?.overdue)} tone={m?.overdue ? "red" : undefined} /></StatGrid></QueryBoundary>
      <Section title="My conversion funnel" subtitle="Students assigned to you who reached each stage"><QueryBoundary q={charts}><FunnelViz data={charts.data?.funnel ?? []} /></QueryBoundary></Section></div>
  );
}

export function ProfileView({ profile }: { profile: Profile }) {
  const { toast } = useToast(); const [busy, setBusy] = useState(false); const [pwd, setPwd] = useState(""); const [pwd2, setPwd2] = useState("");
  const { register, handleSubmit } = useForm({ defaultValues: { full_name: profile.full_name, phone: profile.phone ?? "" } });
  const save = handleSubmit(async (v) => { setBusy(true); try { await api("/api/profile", "POST", { full_name: v.full_name, phone: v.phone || undefined }); toast("success", "Profile saved"); } catch (e) { toast("error", (e as Error).message); } finally { setBusy(false); } });
  const changePwd = async () => { if (pwd.length < 10 || !/\d/.test(pwd) || !/[A-Za-z]/.test(pwd)) return toast("error", "Use at least 10 characters with letters and numbers."); if (pwd !== pwd2) return toast("error", "The passwords don't match."); const { error } = await supabaseBrowser().auth.updateUser({ password: pwd }); if (error) toast("error", error.message); else { toast("success", "Password changed"); setPwd(""); setPwd2(""); } };
  return (
    <div className="max-w-xl space-y-4"><PageHeader title="Profile" />
      <Card className="p-4"><form onSubmit={save} className="space-y-3"><Field label="Full name"><Input {...register("full_name", { required: true })} /></Field><Field label="Mobile"><Input {...register("phone")} inputMode="tel" /></Field><Field label="Email" hint="Contact an administrator to change your sign-in email."><Input value={profile.email} disabled readOnly /></Field><Button type="submit" variant="primary" loading={busy}>Save profile</Button></form></Card>
      <Card className="space-y-3 p-4"><h3 className="font-bold">Change password</h3><Field label="New password"><Input type="password" autoComplete="new-password" value={pwd} onChange={(e) => setPwd(e.target.value)} /></Field><Field label="Confirm new password"><Input type="password" autoComplete="new-password" value={pwd2} onChange={(e) => setPwd2(e.target.value)} /></Field><Button onClick={changePwd}>Update password</Button></Card>
    </div>
  );
}
void useRpc;
