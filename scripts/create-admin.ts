/**
 * Creates the FIRST administrator (the app has no public sign-up).
 *   ADMIN_EMAIL=you@sru.edu.in ADMIN_NAME="Admissions Admin" ADMIN_PASSWORD='…' npm run create-admin
 * Password: 12+ characters. Change it after first sign-in. The script never prints the password.
 */
import { createClient } from "@supabase/supabase-js";
const { NEXT_PUBLIC_SUPABASE_URL: url, SUPABASE_SERVICE_ROLE_KEY: key, ADMIN_EMAIL: email, ADMIN_NAME: name, ADMIN_PASSWORD: password } = process.env;
if (!url || !key || !email || !name || !password) { console.error("Set NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ADMIN_EMAIL, ADMIN_NAME and ADMIN_PASSWORD."); process.exit(1); }
if (password.length < 12 || !/\d/.test(password) || !/[A-Za-z]/.test(password)) { console.error("ADMIN_PASSWORD must be 12+ characters with letters and numbers."); process.exit(1); }
(async () => {
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const c = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } });
  if (c.error || !c.data.user) { console.error("Could not create the user:", c.error?.message); process.exit(1); }
  const p = await admin.from("user_profiles").insert({ id: c.data.user.id, full_name: name, email, role: "ADMIN" });
  if (p.error) { await admin.auth.admin.deleteUser(c.data.user.id); console.error("Profile creation failed; the user was rolled back:", p.error.message); process.exit(1); }
  await admin.from("audit_logs").insert({ actor_id: null, action: "ADMIN_BOOTSTRAPPED", entity: "user", entity_id: c.data.user.id, details: { email } });
  console.log(`Administrator created: ${email}`);
})();
