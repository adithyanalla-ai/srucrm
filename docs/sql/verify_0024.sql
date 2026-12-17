-- verify_0024: catalog-only checks (safe in the Supabase SQL Editor; reads no student data and prints no secret). Every row should show ok = true.
-- Run AFTER 0023 and 0024. Note: two verify_0023 rows ("review + delivery functions exist", "delivery writers") intentionally turn false
-- once 0024 retires the Formspree mirror functions; verify_0024 replaces them.
select 'Formspree mirror functions are retired' as check,
       not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname in ('crm_claim_mirror_retries','crm_record_delivery','crm_delivery_overview')) as ok;
select 'historical lead_delivery_status table is kept (RLS on)' as check,
       coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.lead_delivery_status')), false) as ok;
select 'webhook_events recovery columns' as check,
       (select count(*) from information_schema.columns where table_schema='public' and table_name='webhook_events' and column_name in ('replays','last_replay_at','recovered_at')) = 3 as ok;
select 'new functions exist' as check,
       (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('crm_webhook_note_replay','crm_webhook_mark_recovered','_webhook_error_class','crm_website_integration_overview','crm_website_requeue')) = 5 as ok;
select 'replay / recovered writers: service_role only' as check,
       has_function_privilege('service_role', 'public.crm_webhook_note_replay(text,text)', 'execute') and not has_function_privilege('authenticated', 'public.crm_webhook_note_replay(text,text)', 'execute') and not has_function_privilege('anon', 'public.crm_webhook_note_replay(text,text)', 'execute')
       and has_function_privilege('service_role', 'public.crm_webhook_mark_recovered(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.crm_webhook_mark_recovered(uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_webhook_mark_recovered(uuid)', 'execute') as ok;
select 'admin RPCs: authenticated yes, anon no' as check,
       has_function_privilege('authenticated', 'public.crm_website_integration_overview(integer)', 'execute') and not has_function_privilege('anon', 'public.crm_website_integration_overview(integer)', 'execute')
       and has_function_privilege('authenticated', 'public.crm_website_requeue(uuid[])', 'execute') and not has_function_privilege('anon', 'public.crm_website_requeue(uuid[])', 'execute') as ok;
select 'outbox recovery (0022) is intact' as check,
       exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname in ('crm_website_outbox_enqueue'))
       and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_claim_failed_webhooks') as ok;
