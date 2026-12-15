import { ApiError, authed, body, handler } from "@/lib/server/api";
import { counsellorCreateSchema } from "@/lib/schemas";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
/** Public registration is disabled in Supabase Auth; accounts exist only because an administrator created or invited them here. */
export const POST = handler(async (req) => {
  const { profile } = await authed("ADMIN");
  if (!hasServiceRole()) throw new ApiError(503, "SUPABASE_SERVICE_ROLE_KEY is not configured on the server.");
  const b = await body(req, counsellorCreateSchema);
  const admin = supabaseAdmin();
  const origin = process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin;
  const created = b.mode === "invite"
    ? await admin.auth.admin.inviteUserByEmail(b.email, { redirectTo: `${origin}/auth/callback?next=/reset-password`, data: { full_name: b.full_name } })
    : await admin.auth.admin.createUser({ email: b.email, password: b.password!, email_confirm: true, user_metadata: { full_name: b.full_name } });
  if (created.error || !created.data.user) throw new ApiError(created.error?.status === 422 ? 409 : 400, created.error?.message?.includes("already") ? "An account with this email already exists." : created.error?.message ?? "Could not create the account.");
  const { error } = await admin.from("user_profiles").insert({ id: created.data.user.id, full_name: b.full_name, email: b.email, phone: b.phone || null, role: "COUNSELLOR", daily_capacity: b.daily_capacity });
  if (error) { await admin.auth.admin.deleteUser(created.data.user.id); throw new ApiError(500, "The account could not be completed and was rolled back."); }
  await admin.from("audit_logs").insert({ actor_id: profile.id, action: "COUNSELLOR_CREATED", entity: "user", entity_id: created.data.user.id, details: { email: b.email, mode: b.mode } });
  return { id: created.data.user.id, mode: b.mode };
});
