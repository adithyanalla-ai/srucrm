-- verify_0021: catalog-only checks (safe in the Supabase SQL Editor; reads no student data).
select 'crm_ingest_lead tags WEBSITE enquiries' as check,
       (select position('SRU Admissions Website' in pg_get_functiondef('public.crm_ingest_lead(jsonb)'::regprocedure)) > 0) as ok;
select 'crm_ingest_lead is security definer' as check, (select prosecdef from pg_proc where oid = 'public.crm_ingest_lead(jsonb)'::regprocedure) as ok;
select 'crm_ingest_lead not executable by anon/authenticated' as check,
       not (has_function_privilege('anon', 'public.crm_ingest_lead(jsonb)', 'execute') or has_function_privilege('authenticated', 'public.crm_ingest_lead(jsonb)', 'execute')) as ok;
select 'service_role can still execute crm_ingest_lead' as check, has_function_privilege('service_role', 'public.crm_ingest_lead(jsonb)', 'execute') as ok;
select 'leads.source_detail and lead_enquiries.source_detail exist' as check,
       (select count(*) = 2 from information_schema.columns where table_schema = 'public' and column_name = 'source_detail' and table_name in ('leads', 'lead_enquiries')) as ok;
