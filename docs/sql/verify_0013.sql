-- READ-ONLY verification for migration 0013_fix_scoped_dashboard_functions.sql
-- Paste into the Supabase SQL Editor. It changes nothing and returns no student data. Every row should show ok = true.
with required(fn, args) as (values
  ('crm_dashboard_stats',       'p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'),
  ('crm_chart_data',            'p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'),
  ('crm_source_analytics',      'p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'),
  ('crm_campaign_performance',  'p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'),
  ('crm_team_performance',      'p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'),
  ('crm_dashboard_stats',       'p_from timestamp with time zone, p_to timestamp with time zone'),
  ('crm_chart_data',            'p_from timestamp with time zone, p_to timestamp with time zone'),
  ('crm_team_performance',      'p_from timestamp with time zone, p_to timestamp with time zone'),
  ('crm_assignment_audit',      ''),
  ('crm_test_cleanup_preview',  'p_batch uuid'),
  ('crm_test_cleanup_execute',  'p_batch uuid, p_phrase text, p_expected integer'),
  ('crm_set_batch_test_flag',   'p_batch uuid, p_is_test boolean'),
  ('crm_schema_compat',         '')
)
select 'function' as kind, r.fn || '(' || r.args || ')' as item,
       p.oid is not null as exists_,
       coalesce(has_function_privilege('authenticated', p.oid, 'execute'), false) as authenticated_can_execute,
       coalesce(not has_function_privilege('anon', p.oid, 'execute'), true) as anon_blocked,
       (p.oid is not null and has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute')) as ok
from required r
left join pg_proc p on p.pronamespace = 'public'::regnamespace and p.proname = r.fn and pg_get_function_identity_arguments(p.oid) = r.args
union all
select 'column', c.t || '.' || c.col, exists (select 1 from information_schema.columns i where i.table_schema = 'public' and i.table_name = c.t and i.column_name = c.col), null, null,
       exists (select 1 from information_schema.columns i where i.table_schema = 'public' and i.table_name = c.t and i.column_name = c.col)
from (values ('import_batches','is_test'),('import_batches','override_capacity'),('import_batches','test_cleaned_at'),('import_batches','test_cleaned_by'),
             ('import_batches','test_cleanup_summary'),('leads','is_synthetic'),('leads','import_batch_id')) as c(t, col)
union all
select 'trigger', 'trg_block_test_outbound (blocks outbound WhatsApp to test leads)', exists (select 1 from pg_trigger where tgname = 'trg_block_test_outbound' and not tgisinternal), null, null,
       exists (select 1 from pg_trigger where tgname = 'trg_block_test_outbound' and not tgisinternal)
order by kind, item;
