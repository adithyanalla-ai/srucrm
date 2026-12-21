import "server-only";
import type { supabaseServer } from "@/lib/supabase/server";

/**
 * Session-scoped reads for the social routes. This module never touches the service role: what a person may see is decided by
 * row-level security on THEIR session, not by server code.
 */
type Sb = Awaited<ReturnType<typeof supabaseServer>>;
export async function conversationForReply(sb: Sb, id: string) {
  const { data } = await sb.from("social_conversations").select("id, platform, participant_id, is_test, last_inbound_at, assigned_to").eq("id", id).maybeSingle();
  return data;
}
export async function messageVisible(sb: Sb, id: string) {
  const { data } = await sb.from("social_messages").select("id").eq("id", id).maybeSingle();
  return Boolean(data);
}
