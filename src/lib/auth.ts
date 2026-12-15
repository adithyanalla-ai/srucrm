import "server-only";
import { redirect } from "next/navigation";
import { supabaseServer } from "./supabase/server";
import type { Profile } from "./types";
import type { Role } from "./constants";

/** Resolve the signed-in user's CRM profile. Inactive or profile-less accounts are treated as signed out. */
export async function getProfile(): Promise<Profile | null> {
  const sb = await supabaseServer();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data } = await sb.from("user_profiles").select("id, full_name, email, phone, role, is_active, is_available, daily_capacity").eq("id", user.id).maybeSingle();
  if (!data || !data.is_active) return null;
  return data as Profile;
}

export async function requireRole(role: Role): Promise<Profile> {
  const p = await getProfile();
  if (!p) redirect("/login?error=inactive");
  if (p.role !== role) redirect(p.role === "ADMIN" ? "/admin/dashboard" : "/counsellor/dashboard");
  return p;
}
