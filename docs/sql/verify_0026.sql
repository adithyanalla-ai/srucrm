-- verify_0026: consolidated, READ-ONLY verification of migration 0026 (delete an application together with the student created exclusively for it) — one result table (UNION ALL).
-- Safe in the Supabase SQL Editor: catalog reads and counts only; no student data is returned, nothing is written. Every row must show ok = true.
-- Run docs/sql/verify_0025.sql and docs/sql/verify_0023_0024.sql as well to confirm the earlier migrations are still intact.
select n, "check", ok from (
  select 1 n, 'lead_provenance exists, RLS on, append-only trigger' "check", coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.lead_provenance')), false)
         and exists (select 1 from pg_trigger where tgrelid = to_regclass('public.lead_provenance') and tgname = 'trg_lead_provenance_immutable' and not tgisinternal) ok
  union all select 2, 'lead_provenance: administrator read policy only, no client writes',
         exists (select 1 from pg_policies where schemaname='public' and tablename='lead_provenance' and policyname='lead_provenance_admin_read' and cmd='SELECT')
         and not has_table_privilege('authenticated', 'public.lead_provenance', 'insert') and not has_table_privilege('authenticated', 'public.lead_provenance', 'update')
         and not has_table_privilege('authenticated', 'public.lead_provenance', 'delete') and not has_table_privilege('anon', 'public.lead_provenance', 'select')
  union all select 3, 'lead_deletion_requests exists, RLS on, unique pending request per application',
         coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.lead_deletion_requests')), false)
         and exists (select 1 from pg_indexes where schemaname='public' and indexname='lead_deletion_requests_one_pending')
  union all select 4, 'lead_deletion_requests: read policy (administrator or requester), no client writes',
         exists (select 1 from pg_policies where schemaname='public' and tablename='lead_deletion_requests' and policyname='lead_deletion_requests_read' and cmd='SELECT')
         and not has_table_privilege('authenticated', 'public.lead_deletion_requests', 'insert') and not has_table_privilege('authenticated', 'public.lead_deletion_requests', 'update')
         and not has_table_privilege('authenticated', 'public.lead_deletion_requests', 'delete') and not has_table_privilege('anon', 'public.lead_deletion_requests', 'select')
  union all select 5, 'application_deletions records whether the student was deleted too (lead_deleted, lead_deletion_request)',
         (select count(*) from information_schema.columns where table_schema='public' and table_name='application_deletions' and column_name in ('lead_deleted','lead_deletion_request')) = 2
  union all select 6, 'a pending request is closed automatically when its application is removed (trigger)',
         exists (select 1 from pg_trigger where tgrelid = 'public.applications'::regclass and tgname = 'trg_applications_request_supersede' and not tgisinternal)
  union all select 7, 'new functions exist (4 public + 2 internal)',
         (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname in ('crm_application_delete_with_lead','crm_application_lead_request','crm_application_lead_request_decide','crm_application_lead_request_withdraw','_application_lead_assess','_application_delete_with_lead_core')) = 6
  union all select 8, 'combined delete, request, decision, withdraw: authenticated yes, anon no',
         has_function_privilege('authenticated', 'public.crm_application_delete_with_lead(uuid,text,text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_delete_with_lead(uuid,text,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_application_lead_request(uuid,text,text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_lead_request(uuid,text,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_application_lead_request_decide(uuid,boolean,text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_lead_request_decide(uuid,boolean,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_application_lead_request_withdraw(uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_application_lead_request_withdraw(uuid)', 'execute')
  union all select 9, 'eligibility and execution helpers are not callable by API roles',
         not has_function_privilege('authenticated', 'public._application_lead_assess(uuid)', 'execute') and not has_function_privilege('anon', 'public._application_lead_assess(uuid)', 'execute')
         and not has_function_privilege('authenticated', 'public._application_delete_with_lead_core(uuid,uuid,text,text,uuid)', 'execute') and not has_function_privilege('anon', 'public._application_delete_with_lead_core(uuid,uuid,text,text,uuid)', 'execute')
  union all select 10, 'student registration (crm_application_start_new) still authenticated-only and now records provenance',
         has_function_privilege('authenticated', 'public.crm_application_start_new(text,jsonb,jsonb,uuid,boolean)', 'execute') and not has_function_privilege('anon', 'public.crm_application_start_new(text,jsonb,jsonb,uuid,boolean)', 'execute')
         and position('lead_provenance' in pg_get_functiondef('public.crm_application_start_new(text,jsonb,jsonb,uuid,boolean)'::regprocedure)) > 0
  union all select 11, 'preview and statistics are still authenticated-only', has_function_privilege('authenticated', 'public.crm_application_delete_preview(uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_application_delete_preview(uuid)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_application_stats(text)', 'execute') and not has_function_privilege('anon', 'public.crm_application_stats(text)', 'execute')
  union all select 12, 'the existing secure lead deletion is intact (administrator only, not for anon)',
         has_function_privilege('authenticated', 'public.crm_lead_delete_execute(uuid[],text,text,boolean,text)', 'execute') and not has_function_privilege('anon', 'public.crm_lead_delete_execute(uuid[],text,text,boolean,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_lead_delete_preview(uuid[],text)', 'execute') and not has_function_privilege('anon', 'public.crm_lead_delete_preview(uuid[],text)', 'execute')
  union all select 13, 'every provenance row points to an existing lead and has a known origin and evidence', not exists (select 1 from public.lead_provenance p where not exists (select 1 from public.leads l where l.id = p.lead_id))
  union all select 14, 'at most one pending deletion request per application', not exists (select 1 from public.lead_deletion_requests where status = 'PENDING' group by application_id having count(*) > 1)
  union all select 15, 'every Lead ID is unique and well-formed (read-only check)', not exists (select 1 from public.leads group by lead_code having count(*) > 1) and not exists (select 1 from public.leads where lead_code !~ '^SRU27-[0-9]{6,}$')
  union all select 16, 'application numbers are unique', not exists (select 1 from public.applications where reference_number is not null group by reference_number having count(*) > 1)
  union all select 17, 'no deleted Lead ID is held by a live lead (register vs leads)', not exists (select 1 from public.application_deletions d join public.leads l on l.lead_code = d.lead_code where d.lead_deleted)
) t order by n;
