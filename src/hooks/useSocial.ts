"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { api } from "@/hooks/useLeadActions";
import { useToast } from "@/components/ui/toast";
import { useScope } from "@/hooks/useScope";

export type SocialStatus = "NEW_ENQUIRY" | "AWAITING_RESPONSE" | "IN_CONVERSATION" | "AWAITING_STUDENT_DETAILS" | "QUALIFIED" | "CONVERTED_TO_LEAD" | "NOT_INTERESTED" | "SPAM" | "CLOSED";
export const STATUS_LABEL: Record<SocialStatus, string> = { NEW_ENQUIRY: "New Enquiry", AWAITING_RESPONSE: "Awaiting Response", IN_CONVERSATION: "In Conversation", AWAITING_STUDENT_DETAILS: "Awaiting Student Details", QUALIFIED: "Qualified", CONVERTED_TO_LEAD: "Converted to Lead", NOT_INTERESTED: "Not Interested", SPAM: "Spam / Unrelated", CLOSED: "Closed" };
export const STAFF_STATUSES = (Object.keys(STATUS_LABEL) as SocialStatus[]).filter((s) => s !== "CONVERTED_TO_LEAD");
export const FILTERS = [["all", "All"], ["instagram", "Instagram"], ["facebook", "Facebook"], ["unread", "Unread"], ["unassigned", "Unassigned"], ["mine", "Assigned to me"], ["awaiting", "Awaiting response"], ["qualified", "Qualified"], ["converted", "Converted"]] as const;
export type SocialFilter = (typeof FILTERS)[number][0];

export interface SocialConversation {
  id: string; platform: "INSTAGRAM" | "FACEBOOK" | "WHATSAPP"; participant_id: string; participant_name: string | null; participant_username: string | null; status: SocialStatus; assigned_to: string | null; lead_id: string | null; is_test: boolean;
  unread_count: number; awaiting_reply: boolean; first_inbound_at: string | null; last_inbound_at: string | null; last_message_at: string | null; last_message_preview: string | null; first_response_seconds: number | null;
  contact_name: string | null; contact_mobile: string | null; contact_email: string | null; contact_programme: string | null; contact_qualification: string | null; contact_city: string | null; contact_state: string | null; follow_up_at: string | null; follow_up_note: string | null; created_at: string;
  leads?: { id: string; lead_code: string; full_name: string } | null;
}
export interface SocialMessage { id: string; conversation_id: string; direction: "INBOUND" | "OUTBOUND"; kind: string; body: string | null; attachment_count: number; attachments: { idx: number; kind: string; name?: string | null; mime?: string | null }[]; status: string; error: string | null; sent_by: string | null; is_echo: boolean; created_at: string }
export interface SocialNote { id: string; body: string; author_id: string | null; created_at: string }
export interface SocialTemplate { id: string; category: string; title: string; language: "en" | "te" | "hi"; body: string; is_active: boolean; sort_order: number }
export interface SocialStats { total: number; instagram: number; facebook: number; unread: number; unassigned: number; awaiting_response: number; qualified: number; converted: number; avg_first_response_seconds: number | null }

export const personName = (c: Pick<SocialConversation, "participant_name" | "participant_username" | "contact_name" | "platform">) => c.contact_name || c.participant_name || (c.participant_username ? `@${c.participant_username}` : `${c.platform === "INSTAGRAM" ? "Instagram" : "Facebook"} user`);
export const windowState = (last: string | null, humanAgent = false) => { if (!last) return { open: false, left: 0 }; const span = (humanAgent ? 7 * 24 : 24) * 3_600_000; const left = new Date(last).getTime() + span - Date.now(); return { open: left > 0, left }; };

export function useSocialConversations(role: "ADMIN" | "COUNSELLOR", me: string | null, filter: SocialFilter, search: string) {
  const { scope } = useScope();
  return useQuery({
    queryKey: ["social-conversations", scope, filter, search, me],
    queryFn: async () => {
      let q = supabaseBrowser().from("social_conversations").select("*, leads(id, lead_code, full_name)").not("first_inbound_at", "is", null).order("last_message_at", { ascending: false, nullsFirst: false }).limit(300);
      if (scope !== "ALL") q = q.eq("is_test", scope === "TEST");
      if (filter === "instagram") q = q.eq("platform", "INSTAGRAM"); else if (filter === "facebook") q = q.eq("platform", "FACEBOOK");
      else if (filter === "unread") q = q.gt("unread_count", 0);
      else if (filter === "unassigned") q = q.is("assigned_to", null).not("status", "in", "(SPAM,CLOSED,NOT_INTERESTED,CONVERTED_TO_LEAD)");
      else if (filter === "mine" && me) q = q.eq("assigned_to", me);
      else if (filter === "awaiting") q = q.eq("awaiting_reply", true);
      else if (filter === "qualified") q = q.eq("status", "QUALIFIED"); else if (filter === "converted") q = q.eq("status", "CONVERTED_TO_LEAD");
      else if (role === "COUNSELLOR" || filter === "all") q = q.neq("status", "SPAM");
      const s = search.trim().replace(/[%,()*]/g, " ");
      if (s) q = q.or(`participant_name.ilike.%${s}%,participant_username.ilike.%${s}%,contact_name.ilike.%${s}%,contact_mobile.ilike.%${s}%,last_message_preview.ilike.%${s}%`);
      return unwrap(await q) as unknown as SocialConversation[];
    },
  });
}
export const useSocialMessages = (id: string | null) => useQuery({ queryKey: ["social-messages", id], enabled: !!id, queryFn: async () => unwrap(await supabaseBrowser().from("social_messages").select("id, conversation_id, direction, kind, body, attachment_count, attachments, status, error, sent_by, is_echo, created_at").eq("conversation_id", id!).order("created_at").limit(500)) as unknown as SocialMessage[] });
export const useSocialNotes = (id: string | null) => useQuery({ queryKey: ["social-messages", "notes", id], enabled: !!id, queryFn: async () => unwrap(await supabaseBrowser().from("social_notes").select("id, body, author_id, created_at").eq("conversation_id", id!).order("created_at")) as unknown as SocialNote[] });
export const useSocialTemplates = () => useQuery({ queryKey: ["social-templates"], staleTime: 60_000, queryFn: async () => unwrap(await supabaseBrowser().from("social_reply_templates").select("id, category, title, language, body, is_active, sort_order").order("category").order("language")) as unknown as SocialTemplate[] });
/** Dashboard counters. Errors (e.g. the migration is not applied yet) are surfaced by the caller, never shown as zero. */
export function useSocialStats(args: { p_from: string | null; p_to: string | null; p_scope: string }, enabled = true) {
  return useQuery({ queryKey: ["social-stats", args], enabled, retry: false, queryFn: async () => unwrap(await supabaseBrowser().rpc("crm_social_stats", args)) as SocialStats });
}
export function useSocialAction() {
  const qc = useQueryClient(); const { toast } = useToast();
  const refresh = () => ["social-conversations", "social-messages", "social-stats", "social-unread", "social-templates", "leads", "lead", "stats", "nav-counts", "notifications"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  return useMutation({ mutationFn: (p: { action: string } & Record<string, unknown>) => api<any>("/api/social/action", "POST", p), onSuccess: refresh, onError: (e: Error) => { refresh(); toast("error", e.message); } });
}
export const fmtDuration = (s: number | null | undefined) => (s == null ? "—" : s < 60 ? `${Math.round(s)}s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} d`);
