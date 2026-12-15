"use client";
import { useQuery } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { DirectoryUser } from "@/lib/types";

/** Postgres/PostgREST errors are plain objects — surface them as real Errors so React Query and the UI can show them. */
export function unwrap<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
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
  return useQuery({
    queryKey: ["nav-counts"],
    queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_nav_counts")) as Record<string, number>,
    refetchInterval: 60_000,
  });
}

export function useRpc<T>(key: unknown[], fn: string, args: Record<string, unknown>, enabled = true) {
  return useQuery({ queryKey: key, enabled, queryFn: async () => unwrap(await supabaseBrowser().rpc(fn, args)) as T });
}
