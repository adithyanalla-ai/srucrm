-- Counsellor provisioning and server-side (secret key / service_role) privileges. Additive and idempotent; no data is touched.
--
-- Cause: the Next.js server uses the Supabase SECRET key, which maps to the `service_role` database role. service_role bypasses
-- row-level security but still needs ordinary table GRANTs. Migrations 0001-0009 granted tables only to `authenticated` (SELECT),
-- so on a project without default privileges every direct table write by the server failed with "permission denied for table ...":
-- creating the counsellor profile (and therefore the "rolled back" message), webhook_events logging, integration status, cron run logs.
--
-- Minimum privileges, derived from every `.from("<table>")` call made with the service client (a test keeps this list in sync):

grant select, insert, update on public.user_profiles       to service_role;   -- counsellor provisioning, admin lookup for notifications
grant select, insert         on public.audit_logs          to service_role;   -- append-only: no update/delete
grant select, insert, update on public.webhook_events      to service_role;   -- raw webhook log + retry bookkeeping
grant select, update         on public.integration_settings to service_role;  -- connection status
grant select, insert, update on public.notifications       to service_role;   -- integration alerts (upsert)
grant select, insert, update on public.cron_job_runs       to service_role;   -- scheduled-job execution log
grant select                 on public.leads, public.whatsapp_conversations to service_role;   -- exports, AI-calling and WhatsApp lookups
grant select, insert         on public.follow_ups, public.call_logs to service_role;           -- AI-calling webhook
grant usage, select on sequence public.cron_job_runs_id_seq to service_role;

-- Leftover Auth login from an earlier FAILED provisioning attempt (no profile, never signed in). Lets the API heal it instead of
-- reporting "email already exists" for an account that cannot actually be used. Returns NULL for any real account.
create or replace function public.crm_orphan_auth_user(p_email text) returns uuid
language sql stable security definer set search_path = public, auth as $$
  select u.id from auth.users u
   where lower(u.email) = lower(btrim(p_email))
     and u.last_sign_in_at is null
     and not exists (select 1 from public.user_profiles p where p.id = u.id)
   limit 1
$$;
revoke execute on function public.crm_orphan_auth_user(text) from public, anon, authenticated;
grant execute on function public.crm_orphan_auth_user(text) to service_role;
