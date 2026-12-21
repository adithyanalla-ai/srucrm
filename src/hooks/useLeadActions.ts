"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/toast";

export class ApiFail extends Error { constructor(message: string, public code?: string, public status?: number) { super(message); } }

export async function api<T = unknown>(url: string, method: "POST" | "PATCH" | "GET" = "POST", payload?: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: payload === undefined ? undefined : JSON.stringify(payload) }); }
  catch { throw new ApiFail("Network error — nothing was saved. Check your connection and try again.", "network"); }
  const j = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) throw new ApiFail(j?.message || `Request failed (${res.status})`, j?.code, res.status);
  return j.data as T;
}

/** Invalidate everything a lead change can affect, so both workspaces re-read the persisted state. */
export function useInvalidateCrm() {
  const qc = useQueryClient();
  return () => ["leads", "lead", "stats", "charts", "pipeline", "nav-counts", "follow-ups", "queue", "team", "calendar", "sources", "campaigns", "performance", "applications", "application", "application-stats", "application-docs", "application-history", "lead-deletion-requests", "admissions", "recent-status", "recent-activity", "calls", "wa", "social-conversations", "social-messages", "social-stats", "notifications", "global-search", "import-overview", "assignment-audit"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
}

export function useUpdateLead(opts: { onSaved?: (r: any) => void; quiet?: boolean } = {}) {
  const inv = useInvalidateCrm(); const { toast } = useToast();
  return useMutation({
    mutationFn: ({ id, ...payload }: { id: string } & Record<string, unknown>) => api<{ version: number; stage: string }>(`/api/leads/${id}/update`, "POST", payload),
    onSuccess: (r) => { inv(); if (!opts.quiet) toast("success", "Saved"); opts.onSaved?.(r); },
    onError: (e: Error) => { inv(); toast("error", e.message); },       // refresh so the UI shows what is REALLY persisted, never a phantom success
  });
}

export function useAssign() {
  const inv = useInvalidateCrm(); const { toast } = useToast();
  return useMutation({
    mutationFn: (p: { lead_ids: string[]; counsellor_id?: string; counsellor_ids?: string[]; reason?: string }) => api<{ assigned: number }>("/api/leads/assign", "POST", p),
    onSuccess: (r) => { inv(); toast("success", r.assigned ? `${r.assigned} lead${r.assigned > 1 ? "s" : ""} assigned` : "Nothing changed — those leads already belong to this counsellor"); },
    onError: (e: Error) => toast("error", e.message),
  });
}
