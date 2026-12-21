-- verify_0025: consolidated, READ-ONLY verification of migration 0025 (secure application deletion / cancellation, permanent Lead ID) — one result table (UNION ALL).
-- Safe in the Supabase SQL Editor: catalog reads only; no student data, no writes, no secrets. Every row must show ok = true.
-- Run docs/sql/verify_0023_0024.sql as well to confirm the earlier migrations are still intact.
select n, "check", ok from (
  select 1 n, 'applications cancellation columns (cancelled_at, cancelled_by, cancellation_reason)' "check",
         (select count(*) from information_schema.columns where table_schema='public' and table_name='applications' and column_name in ('cancelled_at','cancelled_by','cancellation_reason')) = 3 ok
  union all select 2, 'application_deletions register exists, RLS on, append-only trigger', coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.application_deletions')), false)
         and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.application_deletions') and tgname = 'trg_application_deletions_immutable' and not tgisinternal)
  union all select 3, 'application_deletions readable by authenticated only through the administrator policy',
         exists (select 1 from pg_policies where schemaname='public' and tablename='application_deletions' and policyname='application_deletions_admin_read' and cmd='SELECT')
         and not has_table_privilege('authenticated', 'public.application_deletions', 'insert') and not has_table_privilege('authenticated', 'public.application_deletions', 'delete')
         and not has_table_privilege('anon', 'public.application_deletions', 'select')
  union all select 4, 'storage_cleanup_queue exists, RLS on, no client privileges', coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.storage_cleanup_queue')), false)
         and not has_table_privilege('authenticated', 'public.storage_cleanup_queue', 'select') and not has_table_privilege('anon', 'public.storage_cleanup_queue', 'select')
  union all select 5, 'Lead ID guard trigger (lead_code is immutable)', exists (select 1 from pg_trigger where tgrelid = 'public.leads'::regclass and tgname = 'trg_leads_code_guard' and not tgisinternal)
  union all select 6, 'application number guard still present (reference_number is immutable)', exists (select 1 from pg_trigger where tgrelid = 'public.applications'::regclass and tgname = 'trg_applications_guard' and not tgisinternal)
  union all select 7, 'cancellation guard trigger (WITHDRAWN only through the workflow)', exists (select 1 from pg_trigger where tgrelid = 'public.applications'::regclass and tgname = 'trg_applications_cancel_guard' and not tgisinternal)
  union all select 8, 'removal functions exist (3 public + helpers)',
         (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('crm_application_delete_preview','crm_application_delete','crm_application_cancel','_application_assess','_application_release_lead','_lead_stage_without_application','_lead_code_guard','_applications_cancel_guard')) = 8
  union all select 9, 'delete / cancel / preview: authenticated yes, anon no',
         has_function_privilege('authenticated', 'public.crm_application_delete(uuid,text,text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_delete(uuid,text,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_application_cancel(uuid,text,text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_cancel(uuid,text,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_application_delete_preview(uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_application_delete_preview(uuid)', 'execute')
  union all select 10, 'internal helpers are not callable by API roles',
         not has_function_privilege('authenticated', 'public._application_assess(uuid,uuid,boolean)', 'execute') and not has_function_privilege('anon', 'public._application_assess(uuid,uuid,boolean)', 'execute')
         and not has_function_privilege('authenticated', 'public._application_release_lead(uuid,uuid,uuid,text)', 'execute')
         and not has_function_privilege('authenticated', 'public._lead_stage_without_application(uuid,uuid)', 'execute')
  union all select 11, 'storage clean-up functions: service_role only',
         has_function_privilege('service_role', 'public.crm_storage_cleanup_claim(integer)', 'execute') and not has_function_privilege('authenticated', 'public.crm_storage_cleanup_claim(integer)', 'execute') and not has_function_privilege('anon', 'public.crm_storage_cleanup_claim(integer)', 'execute')
         and has_function_privilege('service_role', 'public.crm_storage_cleanup_done(uuid[])', 'execute') and not has_function_privilege('authenticated', 'public.crm_storage_cleanup_done(uuid[])', 'execute')
         and has_function_privilege('service_role', 'public.crm_storage_cleanup_fail(uuid,text)', 'execute') and not has_function_privilege('authenticated', 'public.crm_storage_cleanup_fail(uuid,text)', 'execute')
  union all select 12, 'application statistics still authenticated-only', has_function_privilege('authenticated', 'public.crm_application_stats(text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_stats(text)', 'execute')
  union all select 13, 'no unprocessed storage clean-up older than 1 day (files of deleted drafts are being removed)',
         not exists (select 1 from public.storage_cleanup_queue where completed_at is null and queued_at < now() - interval '1 day')
  union all select 14, 'every Lead ID is unique and well-formed (read-only check)',
         not exists (select 1 from public.leads group by lead_code having count(*) > 1) and not exists (select 1 from public.leads where lead_code !~ '^SRU27-[0-9]{6,}$')
  union all select 15, 'application numbers are unique', not exists (select 1 from public.applications where reference_number is not null group by reference_number having count(*) > 1)
) t order by n;
