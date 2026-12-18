-- verify_0023_0024: consolidated, READ-ONLY verification of migrations 0023 + 0024 (one result table, UNION ALL).
-- Safe in the Supabase SQL Editor: catalog reads and one aggregate dashboard call only; no writes, no student data, no secrets.
-- Every row must show ok = true. Retired Formspree mirror functions are NOT in the expected-function list; their removal is checked in section R.
select n, section, "check", ok from (
  -- 0023: duplicate review
  select 1 n, '0023' section, 'duplicate_review_events table with RLS' "check", coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.duplicate_review_events')), false) ok
  union all select 2, '0023', 'lead_enquiries.enquiry_kind column', exists (select 1 from information_schema.columns where table_schema='public' and table_name='lead_enquiries' and column_name='enquiry_kind')
  union all select 3, '0023', 'leads.merged_into / merged_at columns', (select count(*) from information_schema.columns where table_schema='public' and table_name='leads' and column_name in ('merged_into','merged_at')) = 2
  union all select 4, '0023', 'duplicate_candidates review columns', (select count(*) from information_schema.columns where table_schema='public' and table_name='duplicate_candidates'
        and column_name in ('category','match_fields','fingerprint','decided_fingerprint','decision_note','shared_guardian','snoozed_until','reopened_at','reopen_reason')) = 9
  union all select 5, '0023', 'duplicate_candidates statuses allow KEPT_SEPARATE / LINKED',
        exists (select 1 from pg_constraint where conname = 'duplicate_candidates_status_check' and pg_get_constraintdef(oid) like '%KEPT_SEPARATE%' and pg_get_constraintdef(oid) like '%LINKED%')
  union all select 6, '0023', 'duplicate-review functions exist (7, retired mirror functions excluded)',
        (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('crm_duplicate_summary','crm_duplicate_list','crm_duplicate_detail','crm_duplicate_decide','crm_repeat_enquiries','_merge_leads','_record_duplicate_candidate')) = 7
  union all select 7, '0023', 'review RPCs: authenticated yes, anon no',
        has_function_privilege('authenticated', 'public.crm_duplicate_decide(uuid,text,jsonb)', 'execute') and not has_function_privilege('anon', 'public.crm_duplicate_decide(uuid,text,jsonb)', 'execute')
        and has_function_privilege('authenticated', 'public.crm_duplicate_summary(text)', 'execute') and not has_function_privilege('anon', 'public.crm_duplicate_summary(text)', 'execute')
  union all select 8, '0023', 'internal helpers are not callable by API roles',
        not has_function_privilege('authenticated', 'public._merge_leads(uuid,uuid,uuid,text,text)', 'execute') and not has_function_privilege('anon', 'public._merge_leads(uuid,uuid,uuid,text,text)', 'execute')
        and not has_function_privilege('authenticated', 'public._record_duplicate_candidate(uuid,uuid,text,text,text[],numeric)', 'execute')
  union all select 9, '0023', 'strict name matcher: spelling variants not auto-matched, contained names are',
        public._names_alike('Rahul Kumar Sharma', 'Rahul') and not public._names_alike('Rohit Sharma', 'Rohit Sharna') and not public._names_alike('Meena Kumar', 'Ravi Kumar')
  union all select 10, '0023', 'dashboard exposes unique/enquiry/repeat/pending keys',
        (public.crm_dashboard_stats(now() - interval '1 day', now(), 'PRODUCTION')) ?& array['total_unique','total_enquiries','repeat_enquiries','rapid_repeats','pending_duplicates','needs_review']
  union all select 11, '0023', 'no review item is left without a category / fingerprint', not exists (select 1 from public.duplicate_candidates where category is null or fingerprint is null)
  -- 0024: CRM-only delivery
  union all select 20, '0024', 'webhook_events recovery columns (replays, last_replay_at, recovered_at)',
        (select count(*) from information_schema.columns where table_schema='public' and table_name='webhook_events' and column_name in ('replays','last_replay_at','recovered_at')) = 3
  union all select 21, '0024', 'new functions exist (5)',
        (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('crm_webhook_note_replay','crm_webhook_mark_recovered','_webhook_error_class','crm_website_integration_overview','crm_website_requeue')) = 5
  union all select 22, '0024', 'replay / recovered writers: service_role only',
        has_function_privilege('service_role', 'public.crm_webhook_note_replay(text,text)', 'execute') and not has_function_privilege('authenticated', 'public.crm_webhook_note_replay(text,text)', 'execute') and not has_function_privilege('anon', 'public.crm_webhook_note_replay(text,text)', 'execute')
        and has_function_privilege('service_role', 'public.crm_webhook_mark_recovered(uuid)', 'execute') and not has_function_privilege('authenticated', 'public.crm_webhook_mark_recovered(uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_webhook_mark_recovered(uuid)', 'execute')
  union all select 23, '0024', 'admin RPCs: authenticated yes, anon no',
        has_function_privilege('authenticated', 'public.crm_website_integration_overview(integer)', 'execute') and not has_function_privilege('anon', 'public.crm_website_integration_overview(integer)', 'execute')
        and has_function_privilege('authenticated', 'public.crm_website_requeue(uuid[])', 'execute') and not has_function_privilege('anon', 'public.crm_website_requeue(uuid[])', 'execute')
  union all select 24, '0024', 'error classifier is internal (not callable by API roles)',
        not has_function_privilege('authenticated', 'public._webhook_error_class(text)', 'execute') and not has_function_privilege('anon', 'public._webhook_error_class(text)', 'execute')
  -- 0022 recovery infrastructure must survive
  union all select 30, '0022', 'outbox recovery intact (enqueue + claim functions)',
        exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_website_outbox_enqueue')
        and exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_claim_failed_webhooks')
  -- History kept
  union all select 40, 'H', 'historical lead_delivery_status table kept (RLS on)', coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.lead_delivery_status')), false)
  -- R: retired Formspree mirror functions are gone (checked separately from the expected-function lists above)
  union all select 50, 'R', 'retired: crm_claim_mirror_retries removed', not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_claim_mirror_retries')
  union all select 51, 'R', 'retired: crm_record_delivery removed', not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_record_delivery')
  union all select 52, 'R', 'retired: crm_delivery_overview removed', not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'crm_delivery_overview')
) t order by n;
