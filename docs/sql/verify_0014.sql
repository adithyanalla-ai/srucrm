-- READ-ONLY verification for migration 0014_import_batch_management.sql (dashboard "Manage Imports").
-- Paste into the Supabase SQL Editor. It changes nothing and returns no student data. Every row should show ok = true.
with required(fn, args) as (values
  ('crm_import_batches_overview', ''),
  ('crm_import_cleanup_preview',  'p_batches uuid[]'),
  ('crm_import_cleanup_execute',  'p_batches uuid[], p_phrase text, p_expected_leads integer, p_expected_repeats integer'),
  ('crm_schema_compat',           '')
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
from (values ('import_batches','cleanup_status'),('import_batches','cleaned_at'),('import_batches','cleaned_by'),('import_batches','cleanup_summary')) as c(t, col)
union all
-- internal helpers must NOT be callable from the API
select 'helper_not_exposed', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', true, has_function_privilege('authenticated', p.oid, 'execute'), not has_function_privilege('anon', p.oid, 'execute'),
       (not has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute'))
from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('_import_cleanup_classify', '_import_cleanup_repeats', '_import_cleanup_dependents', '_import_cleanup_plan', '_import_cleanup_validate')
order by kind, item;
