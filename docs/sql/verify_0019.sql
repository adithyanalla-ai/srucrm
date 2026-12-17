-- Verify 0019_online_offline_application_management.sql. Read-only. Every row should show ok = true.
select 'compat reports ok' as check, (public.crm_schema_compat() ->> 'ok')::boolean as ok;
select 'new tables exist' as check, count(*) = 2 as ok from information_schema.tables where table_schema = 'public' and table_name in ('application_documents', 'application_history');
select 'application columns exist' as check, count(*) = 20 as ok from information_schema.columns where table_schema = 'public' and table_name = 'applications'
  and column_name in ('method','app_status','template_version','academic_session','form_data','data_version','completion_pct','submitted_data','pdf_snapshot_path','pdf_snapshot_at','offline_form_received_at','created_by','assigned_counsellor','reviewed_by','reviewed_at','review_remarks','payment_reference','updated_by','reference_number','submitted_at');
select 'application number sequence exists' as check, to_regclass('public.application_no_seq') is not null as ok;
select 'row level security enabled' as check, bool_and(relrowsecurity) as ok from pg_class where oid in ('public.applications'::regclass, 'public.application_documents'::regclass, 'public.application_history'::regclass);
select 'application functions: authenticated only, never anon/service_role' as check,
  count(*) = 9 and bool_and(has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute') and not has_function_privilege('service_role', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname like 'crm\_application\_%';
select 'internal helpers are not callable by app roles' as check,
  bool_and(not has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute')) as ok
  from pg_proc where pronamespace = 'public'::regnamespace and proname in ('_next_application_no', '_app_event', '_app_lead_submitted');
select 'document and history tables cannot be written directly by app roles' as check,
  not has_table_privilege('authenticated', 'public.application_documents', 'insert,update,delete') and not has_table_privilege('authenticated', 'public.application_history', 'insert,update,delete')
  and not has_table_privilege('anon', 'public.application_documents', 'select') as ok;
select 'storage bucket application-documents exists and is PRIVATE (created on first upload if absent)' as check,
  coalesce((select not public from storage.buckets where id = 'application-documents'), true) as ok;
select 'no storage policy exposes the bucket' as check,
  not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%application-documents%') as ok;
select 'latest migration is 0019' as check, (public.crm_schema_compat() ->> 'latest_migration') like '0019%' as ok;
