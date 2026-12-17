-- READ-ONLY verification for migration 0018_fix_manual_lead_deletion.sql. Changes nothing, returns no student data.
-- Every row of the first result should show ok = true.
with required(fn, args) as (values
  ('crm_lead_delete_preview', 'p_lead_ids uuid[], p_scope text'),
  ('crm_lead_delete_execute', 'p_lead_ids uuid[], p_scope text, p_phrase text, p_confirm_activity boolean, p_reason text'),
  ('crm_schema_compat', '')
)
select 'function' as kind, r.fn || '(' || r.args || ')' as item, p.oid is not null as exists_,
       coalesce(has_function_privilege('authenticated', p.oid, 'execute'), false) as authenticated_can_execute,
       coalesce(not has_function_privilege('anon', p.oid, 'execute'), true) as anon_blocked,
       (p.oid is not null and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')) as ok
from required r
left join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = r.fn and pg_get_function_identity_arguments(p.oid) = r.args
union all
select 'helper_not_exposed', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', true, has_function_privilege('authenticated', p.oid, 'execute'), not has_function_privilege('anon', p.oid, 'execute'),
       (not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_lead_delete_classify', '_lead_delete_rows')
union all
-- clients must have no direct way to delete leads: no DELETE privilege for anon / authenticated, and no DELETE policy
select 'no_direct_delete_privilege', 'leads', true, null, null,
       not has_table_privilege('anon', 'public.leads', 'DELETE') and not has_table_privilege('authenticated', 'public.leads', 'DELETE')
union all
select 'no_delete_policy_on_leads', 'leads', true, null, null, not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leads' and cmd in ('DELETE', 'ALL'))
union all
select 'rls_enabled', 'leads', true, null, null, (select relrowsecurity from pg_class where oid = 'public.leads'::regclass)
union all
select 'preview_is_read_only', 'crm_lead_delete_preview', true, null, null, (select p.provolatile = 's' and position('temporary' in lower(pg_get_functiondef(p.oid))) = 0 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'crm_lead_delete_preview')
union all
select 'execute_has_no_scratch_table', 'crm_lead_delete_execute', true, null, null, (select position('temporary' in lower(pg_get_functiondef(p.oid))) = 0 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'crm_lead_delete_execute')
order by kind, item;

-- Context only (numbers, no personal data)
select 'production_leads' as metric, count(*) as n from public.leads where deleted_at is null and not is_synthetic
union all select 'test_leads', count(*) from public.leads where deleted_at is null and is_synthetic
union all select 'leads_protected_by_admission_or_payment', count(*) from public.leads l where l.deleted_at is null and (l.admission_confirmed_at is not null
  or exists (select 1 from public.admissions a where a.lead_id = l.id) or exists (select 1 from public.applications ap where ap.lead_id = l.id and ap.fee_status <> 'NOT_STARTED'));


-- DRY RUN (read-only; deletes nothing, changes nothing). Calls the real preview as the first active administrator on one production lead.
-- If it fails, the error text shown by the SQL editor IS the real cause — send it (it contains no student data).
with a as (select id from public.user_profiles where role = 'ADMIN' and is_active order by created_at limit 1),
     l as (select id from public.leads where deleted_at is null and not is_synthetic order by created_at limit 1),
     s as materialized (select set_config('request.jwt.claims', json_build_object('sub', a.id, 'role', 'authenticated')::text, true) c1,
                               set_config('request.jwt.claim.sub', a.id::text, true) c2 from a offset 0)
select p.r ->> 'selected' as selected, p.r ->> 'eligible' as eligible, p.r ->> 'protected' as protected, p.r -> 'will_delete' as related_records, p.r -> 'counsellors_affected' as counsellors
from s, l, lateral (select public.crm_lead_delete_preview(array[l.id], 'PRODUCTION') as r) p;
