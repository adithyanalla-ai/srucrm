"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";

export type LiveState = "connecting" | "live" | "reconnecting";

/**
 * Permission-scoped realtime. Supabase Realtime applies each table's SELECT policy, so a counsellor only receives events for
 * leads they own and an admin receives everything. Events never carry state into the UI directly: they invalidate the affected
 * queries and the UI re-reads from the database, so what is shown always equals what is persisted.
 * After any disconnect, a SUBSCRIBED event triggers a full reconcile of every active query.
 */
export function useRealtimeSync(userId: string): LiveState {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>("connecting");
  const hadDrop = useRef(false);

  useEffect(() => {
    const sb = supabaseBrowser();
    const timers: Record<string, ReturnType<typeof setTimeout>> = {};
    const bump = (group: string, keys: string[]) => {
      clearTimeout(timers[group]);                                  // coalesce bursts (bulk assignment, imports)
      timers[group] = setTimeout(() => keys.forEach((k) => qc.invalidateQueries({ queryKey: [k] })), 250);
    };
    const leadKeys = ["leads", "lead", "stats", "charts", "pipeline", "nav-counts", "team", "sources", "campaigns", "queue", "applications", "admissions", "performance", "follow-ups", "recent-status", "recent-activity", "import-overview", "assignment-audit"];
    const channel = sb.channel(`crm-sync-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "leads" }, () => bump("leads", leadKeys))
      .on("postgres_changes", { event: "*", schema: "public", table: "import_batches" }, () => bump("ib", ["import-overview", "import-batches", "assignment-audit"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "follow_ups" }, () => bump("fu", ["follow-ups", "lead", "stats", "nav-counts", "team", "queue", "calendar"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "notifications" }, () => bump("nt", ["notifications", "nav-counts"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "whatsapp_messages" }, () => bump("wa", ["wa", "nav-counts", "queue"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "whatsapp_conversations" }, () => bump("wc", ["wa", "nav-counts"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "lead_activities" }, () => bump("act", ["lead", "recent-activity", "recent-status"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "lead_status_history" }, () => bump("sh", ["lead", "recent-status", "performance", "team"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "call_logs" }, () => bump("cl", ["lead", "calls", "performance", "team"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "admissions" }, () => bump("ad", ["admissions", "stats", "team"]))
      .on("postgres_changes", { event: "*", schema: "public", table: "applications" }, () => bump("ap", ["applications", "lead"]))
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          setState("live");
          if (hadDrop.current) { hadDrop.current = false; qc.invalidateQueries(); }       // reconcile everything after a gap
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          hadDrop.current = true; setState("reconnecting");
        }
      });
    const online = () => qc.invalidateQueries();
    const offline = () => { hadDrop.current = true; setState("reconnecting"); };
    window.addEventListener("online", online); window.addEventListener("offline", offline);
    return () => { Object.values(timers).forEach(clearTimeout); window.removeEventListener("online", online); window.removeEventListener("offline", offline); sb.removeChannel(channel); };
  }, [qc, userId]);

  return state;
}
