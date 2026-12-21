"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";

export type LiveState = "connecting" | "live" | "reconnecting";

/** Query-key prefixes that depend on lead data. A lead INSERT/UPDATE/DELETE (or a cascading delete of its rows) refreshes all of them. */
export const LEAD_KEYS = ["leads", "lead", "stats", "charts", "pipeline", "nav-counts", "team", "sources", "campaigns", "queue", "applications", "application", "application-stats", "application-docs", "application-history", "lead-deletion-requests", "admissions", "performance", "follow-ups", "calls", "calendar", "wa", "notifications", "global-search", "recent-status", "recent-activity", "import-overview", "assignment-audit"];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Listener = { on: (...args: any[]) => any };

/** Registers every table listener. Each listener reacts to INSERT, UPDATE and DELETE (so deleted imports vanish without a reload). */
export function bindCrmListeners<C extends Listener>(channel: C, bump: (group: string, keys: string[]) => void): C {
  const t = (table: string, group: string, keys: string[]) => (channel as Listener).on("postgres_changes", { event: "*", schema: "public", table }, () => bump(group, keys));
  t("leads", "leads", LEAD_KEYS);
  t("import_batches", "ib", ["import-overview", "import-batches", "assignment-audit"]);
  t("follow_ups", "fu", ["follow-ups", "lead", "stats", "nav-counts", "team", "queue", "calendar"]);
  t("notifications", "nt", ["notifications", "nav-counts"]);
  t("whatsapp_messages", "wa", ["wa", "nav-counts", "queue"]);
  t("whatsapp_conversations", "wc", ["wa", "nav-counts"]);
  t("social_conversations", "sc", ["social-conversations", "social-stats", "social-unread", "notifications", "nav-counts"]);
  t("social_messages", "sm", ["social-messages", "social-conversations", "social-stats"]);
  t("lead_activities", "act", ["lead", "recent-activity", "recent-status"]);
  t("lead_status_history", "sh", ["lead", "recent-status", "performance", "team"]);
  t("call_logs", "cl", ["lead", "calls", "performance", "team"]);
  t("admissions", "ad", ["admissions", "stats", "team"]);
  t("applications", "ap", ["applications", "application", "application-stats", "lead", "stats", "team", "nav-counts"]);
  t("application_documents", "apd", ["application-docs", "application", "applications", "application-stats"]);
  t("application_history", "aph", ["application-history"]);
  t("lead_deletion_requests", "ldr", ["lead-deletion-requests", "application-stats", "applications", "nav-counts"]);
  t("duplicate_candidates", "dc", ["leads", "nav-counts", "stats"]);          // sidebar badge + Duplicate Review tabs (administrators only receive these)
  t("lead_delivery_status", "lds", ["delivery-overview"]);
  return channel;
}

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
    const channel = bindCrmListeners(sb.channel(`crm-sync-${userId}`), bump)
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
