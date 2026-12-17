-- READ-ONLY verification for migration 0017_manual_and_bulk_lead_deletion.sql. Changes nothing, returns no student data.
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
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '_lead_delete_classify'
union all
-- clients must have no direct way to delete leads: no DELETE privilege for anon / authenticated, and no DELETE policy
select 'no_direct_delete_privilege', 'leads', true, null, null,
       not has_table_privilege('anon', 'public.leads', 'DELETE') and not has_table_privilege('authenticated', 'public.leads', 'DELETE')
union all
select 'no_delete_policy_on_leads', 'leads', true, null, null, not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leads' and cmd in ('DELETE', 'ALL'))
union all
select 'rls_enabled', 'leads', true, null, null, (select relrowsecurity from pg_class where oid = 'public.leads'::regclass)
order by kind, item;

-- Context only (numbers, no personal data)
select 'production_leads' as metric, count(*) as n from public.leads where deleted_at is null and not is_synthetic
union all select 'test_leads', count(*) from public.leads where deleted_at is null and is_synthetic
union all select 'leads_protected_by_admission_or_payment', count(*) from public.leads l where l.deleted_at is null and (l.admission_confirmed_at is not null
  or exists (select 1 from public.admissions a where a.lead_id = l.id) or exists (select 1 from public.applications ap where ap.lead_id = l.id and ap.fee_status <> 'NOT_STARTED'));
