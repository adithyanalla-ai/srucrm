"use client";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { DirectoryUser } from "@/lib/types";
import { useScope } from "@/hooks/useScope";

/** Postgres/PostgREST errors are plain objects — surface them as real Errors so React Query and the UI can show them. */
export function unwrap<T>(res: { data: T | null; error: { message: string; code?: string } | null }): T {
  if (res.error) throw new Error(describeDbError(res.error));
  return res.data as T;
}

/**
 * A missing database function/column means the deployed app is newer than the database. Say so plainly (never show zeros) and name the
 * migration to apply. Only the function name is echoed: no argument values, ids or student data are ever part of these messages.
 */
export function describeDbError(e: { message: string; code?: string }): string {
  const fn = /function (?:public\.)?([a-z_0-9]+)\(/i.exec(e.message)?.[1];
  const missingFn = e.code === "PGRST202" || /Could not find the function|schema cache/i.test(e.message);
  if (missingFn) return `Database update required: this page needs the database function ${fn ?? "(unknown)"} which is missing or has a different signature. An administrator must apply supabase/migrations/${fn?.startsWith("crm_lead_delete_") ? "0017_manual_and_bulk_lead_deletion.sql and 0018_fix_manual_lead_deletion.sql" : fn?.startsWith("crm_import_") ? "0014_import_batch_management.sql" : fn === "crm_nav_counts" || fn === "crm_team_snapshot" ? "0015_test_scope_and_import_cleanup_consistency.sql" : "0013_fix_scoped_dashboard_functions.sql"} in the Supabase SQL Editor (Settings → Data Management shows a compatibility report). No data was changed.`;
  if (/column .* does not exist|relation .* does not exist/i.test(e.message) && e.code !== "PGRST116") return "Database update required: a table or column this page needs is missing. An administrator must apply the latest migration (0013_fix_scoped_dashboard_functions.sql). No data was changed.";
  return e.message;
}

export function useDirectory() {
  return useQuery({
    queryKey: ["directory"],
    queryFn: async () => unwrap(await supabaseBrowser().from("user_directory").select("id, full_name, role, is_active").order("full_name")) as DirectoryUser[],
    staleTime: 60_000,
  });
}
export const nameOf = (dir: DirectoryUser[] | undefined, id?: string | null) => (id ? dir?.find((d) => d.id === id)?.full_name ?? "Unknown user" : null);

export function useNavCounts() {
  const { scope } = useScope();
  return useQuery({
    queryKey: ["nav-counts", scope],
    queryFn: async (): Promise<Record<string, number>> => {
      const base = unwrap(await supabaseBrowser().rpc("crm_nav_counts", { p_scope: scope })) as Record<string, number>;
      // Social unread badge. Separate call so a database that has not received migration 0027 yet keeps working (badge simply stays hidden).
      const social = await supabaseBrowser().rpc("crm_social_unread_count", { p_scope: scope });
      return { ...base, unread_social: social.error ? 0 : Number(social.data ?? 0) };
    },
    refetchInterval: 60_000,
  });
}

export function useRpc<T>(key: unknown[], fn: string, args: Record<string, unknown>, enabled = true) {
  return useQuery({ queryKey: key, enabled, queryFn: async () => unwrap(await supabaseBrowser().rpc(fn, args)) as T });
}
