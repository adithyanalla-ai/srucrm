-- READ-ONLY verification for migration 0015_test_scope_and_import_cleanup_consistency.sql.
-- Paste into the Supabase SQL Editor. It changes nothing and returns no student data. Every row should show ok = true.
with required(fn, args) as (values
  ('crm_nav_counts', 'p_scope text'), ('crm_nav_counts', ''),
  ('crm_team_snapshot', 'p_scope text'), ('crm_team_snapshot', ''),
  ('crm_assignment_audit', ''), ('crm_import_batches_overview', ''),
  ('crm_import_cleanup_execute', 'p_batches uuid[], p_phrase text, p_expected_leads integer, p_expected_repeats integer'),
  ('crm_schema_compat', '')
)
select 'function' as kind, r.fn || '(' || r.args || ')' as item, p.oid is not null as exists_,
       coalesce(has_function_privilege('authenticated', p.oid, 'execute'), false) as authenticated_can_execute,
       coalesce(not has_function_privilege('anon', p.oid, 'execute'), true) as anon_blocked,
       (p.oid is not null and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')) as ok
from required r
left join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = r.fn and pg_get_function_identity_arguments(p.oid) = r.args
union all
-- helpers must exist but must NOT be callable from the API
select 'helper_not_exposed', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', true, has_function_privilege('authenticated', p.oid, 'execute'), not has_function_privilege('anon', p.oid, 'execute'),
       (not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_assignments_today', '_import_pick_counsellor', '_import_has_capacity', '_auto_assign')
union all
-- the capacity helper exists (production and test assignments are counted separately)
select 'helper_exists', '_assignments_today(uuid, boolean)', exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '_assignments_today'), null, null,
       exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '_assignments_today')
order by kind, item;

-- Counts by scope (numbers only): production should not include test leads; capacity today is shown for both buckets.
select 'production_leads' as metric, count(*) as n from public.leads where deleted_at is null and not is_synthetic
union all select 'test_leads', count(*) from public.leads where deleted_at is null and is_synthetic
union all select 'assignments_today_production', count(*) from public.lead_assignments a join public.leads l on l.id = a.lead_id where a.assigned_at >= public._ist_day_start() and not l.is_synthetic
union all select 'assignments_today_test', count(*) from public.lead_assignments a join public.leads l on l.id = a.lead_id where a.assigned_at >= public._ist_day_start() and l.is_synthetic;
