import { ApiError, authed, body, handler } from "@/lib/server/api";
import { counsellorCreateSchema } from "@/lib/schemas";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { classify, errFields, keyKind, makeLogger, newRequestId, toApiError } from "@/lib/server/provisioning";

export const dynamic = "force-dynamic";

/**
 * Public registration is disabled in Supabase Auth; accounts exist only because an administrator created or invited them here.
 * Provisioning is two steps that cannot share a transaction (Auth user, then profile), so every failure path is compensated and the
 * compensation is VERIFIED. A leftover Auth user without a profile (from an earlier failed attempt) is detected and healed, never silently reused.
 */
export const POST = handler(async (req) => {
  const rid = newRequestId(), log = makeLogger(rid);
  const { profile } = await authed("ADMIN");
  log("authorize", { ok: true, key_kind: keyKind(process.env.SUPABASE_SERVICE_ROLE_KEY) });
  if (!hasServiceRole()) { log("authorize", { ok: false, category: "api_key", detail: "service role not configured" }); throw new ApiError(503, `SUPABASE_SERVICE_ROLE_KEY is not configured on the server. (ref ${rid})`, "provision_api_key"); }
  let b;
  try { b = await body(req, counsellorCreateSchema); } catch (e) { log("validate", { ok: false, category: "validation" }); throw e; }
  log("validate", { ok: true, mode: b.mode, has_phone: !!b.phone, capacity: b.daily_capacity });

  const admin = supabaseAdmin();
  const origin = process.env.NEXT_PUBLIC_APP_URL || new URL(req.url).origin;
  const createAuth = () => b.mode === "invite"
    ? admin.auth.admin.inviteUserByEmail(b.email, { redirectTo: `${origin}/auth/callback?next=/reset-password`, data: { full_name: b.full_name } })
    : admin.auth.admin.createUser({ email: b.email, password: b.password!, email_confirm: true, user_metadata: { full_name: b.full_name } });

  let created = await createAuth();
  if (created.error && classify(created.error) === "duplicate") {
    // Is it a REAL existing account, or an orphan Auth user (no profile, never signed in) left by an earlier failed attempt?
    const orphan = await admin.rpc("crm_orphan_auth_user", { p_email: b.email });
    if (!orphan.error && orphan.data) {
      const del = await admin.auth.admin.deleteUser(orphan.data as string);
      log("heal_orphan", { ok: !del.error, ...(del.error ? errFields(del.error) : {}) });
      if (!del.error) created = await createAuth();
    }
  }
  if (created.error || !created.data.user) { log("auth_create", { ok: false, ...errFields(created.error) }); throw toApiError(created.error, rid); }
  const uid = created.data.user.id;
  log("auth_create", { ok: true, mode: b.mode });

  const ins = await admin.from("user_profiles").insert({ id: uid, full_name: b.full_name, email: b.email, phone: b.phone || null, role: "COUNSELLOR", daily_capacity: b.daily_capacity });
  if (ins.error) {
    log("profile_insert", { ok: false, ...errFields(ins.error) });
    // Compensate, then verify instead of assuming.
    const del = await admin.auth.admin.deleteUser(uid);
    const still = await admin.auth.admin.getUserById(uid);
    const authGone = still.error ? (still.error.status === 404 || /not.?found/i.test(String(still.error.code ?? still.error.message))) : !still.data?.user;
    const profGone = !(await admin.from("user_profiles").select("id").eq("id", uid).maybeSingle()).data;
    log("rollback", { ok: authGone && profGone, auth_user_removed: authGone, profile_absent: profGone, ...(del.error ? { delete_error: errFields(del.error) } : {}) });
    if (!(authGone && profGone)) throw new ApiError(500, `The account was only partly created and could not be fully cleaned up. Try the same email again — the leftover login is removed automatically — or report ref ${rid}.`, "provision_partial");
    throw toApiError(ins.error, rid);
  }
  log("profile_insert", { ok: true });

  const aud = await admin.from("audit_logs").insert({ actor_id: profile.id, action: "COUNSELLOR_CREATED", entity: "user", entity_id: uid, details: { email: b.email, mode: b.mode } });
  log("audit", aud.error ? { ok: false, ...errFields(aud.error) } : { ok: true });   // the account exists and is valid; a missing audit row is reported, not rolled back
  log("success", { ok: true, mode: b.mode });
  return { id: uid, mode: b.mode, audited: !aud.error };
});
