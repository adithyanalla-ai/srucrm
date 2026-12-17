-- READ-ONLY verification for migration 0016_unrestricted_lead_distribution.sql. Changes nothing, returns no student data.
-- Every row of the first result should show ok = true.
with required(fn, args) as (values
  ('crm_distribute_unassigned_preview', 'p_scope text'),
  ('crm_distribute_unassigned_chunk', 'p_lead_ids uuid[], p_counsellors uuid[], p_offset integer'),
  ('crm_team_snapshot', 'p_scope text'), ('crm_import_process_chunk', 'p_batch uuid, p_limit integer'), ('crm_schema_compat', '')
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
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_import_pick_counsellor_for_batch', '_import_pick_counsellor', '_import_has_capacity', '_auto_assign', '_assignments_today')
union all
-- no assignment function may still compare against the daily target (daily_capacity); only reporting functions may mention it
select 'no_capacity_check_in_assignment', p.proname, true, null, null, position('daily_capacity' in pg_get_functiondef(p.oid)) = 0
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_auto_assign', '_assign_one', '_import_pick_counsellor_for_batch', '_import_pick_counsellor', '_import_has_capacity', 'crm_import_process_chunk', 'crm_distribute_leads', 'crm_assign_leads', 'crm_distribute_unassigned_chunk')
order by kind, item;

-- Context only (numbers, no personal data): who is eligible and how many leads are waiting.
select 'eligible_counsellors' as metric, count(*) as n from public.user_profiles where role = 'COUNSELLOR' and is_active and is_available
union all select 'open_unassigned_production_leads', count(*) from public.leads where deleted_at is null and assigned_to is null and not is_synthetic and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')
union all select 'counsellors_above_daily_target_today', count(*) from public.user_profiles p where p.role = 'COUNSELLOR' and public._assignments_today(p.id, false) > p.daily_capacity;
