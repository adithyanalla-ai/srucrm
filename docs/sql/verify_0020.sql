-- Verify 0020_fix_application_creation_workflow.sql. Read-only. Every row should show ok = true.
-- Runs in the Supabase SQL Editor as-is: plain catalog checks, plus crm_schema_compat(), which now also accepts a database administrator with no app login.
select 'crm_application_start_new exists with the expected arguments' as check,
  exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_application_start_new'
          and pg_get_function_identity_arguments(oid) = 'p_method text, p_student jsonb, p_data jsonb, p_assign_to uuid, p_auto boolean') as ok;
select 'start_new is authenticated-only (never anon / service_role / public)' as check,
  has_function_privilege('authenticated', 'public.crm_application_start_new(text,jsonb,jsonb,uuid,boolean)', 'execute')
  and not has_function_privilege('anon', 'public.crm_application_start_new(text,jsonb,jsonb,uuid,boolean)', 'execute')
  and not has_function_privilege('service_role', 'public.crm_application_start_new(text,jsonb,jsonb,uuid,boolean)', 'execute') as ok;
select 'all earlier application functions still authenticated-only' as check,
  count(*) >= 10 and bool_and(has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute') and not has_function_privilege('service_role', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname like 'crm\_application\_%';
select 'ingest core stays internal (not callable by app roles)' as check,
  not has_function_privilege('authenticated', 'public._ingest_core(jsonb,uuid,boolean)', 'execute') and not has_function_privilege('anon', 'public._ingest_core(jsonb,uuid,boolean)', 'execute') as ok;
select 'application tables keep row level security' as check, bool_and(relrowsecurity) as ok
  from pg_class where oid in ('public.applications'::regclass, 'public.application_documents'::regclass, 'public.application_history'::regclass);
select 'no application number was issued twice' as check, not exists (select 1 from public.applications where reference_number is not null group by reference_number having count(*) > 1) as ok;
select 'schema compatibility report is ok and at 0020' as check,
  (public.crm_schema_compat() ->> 'ok')::boolean and (public.crm_schema_compat() ->> 'latest_migration') like '0020%' as ok;
