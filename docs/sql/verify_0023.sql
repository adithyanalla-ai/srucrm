-- verify_0023: catalog-only checks (safe in the Supabase SQL Editor; reads no student data and prints no secret). Every row should show ok = true.
select 'lead_delivery_status table with RLS' as check, coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.lead_delivery_status')), false) as ok;
select 'duplicate_review_events table with RLS' as check, coalesce((select relrowsecurity from pg_class where oid = to_regclass('public.duplicate_review_events')), false) as ok;
select 'lead_enquiries.enquiry_kind column' as check, exists (select 1 from information_schema.columns where table_schema='public' and table_name='lead_enquiries' and column_name='enquiry_kind') as ok;
select 'leads.merged_into / merged_at columns' as check, (select count(*) from information_schema.columns where table_schema='public' and table_name='leads' and column_name in ('merged_into','merged_at')) = 2 as ok;
select 'duplicate_candidates review columns' as check, (select count(*) from information_schema.columns where table_schema='public' and table_name='duplicate_candidates'
        and column_name in ('category','match_fields','fingerprint','decided_fingerprint','decision_note','shared_guardian','snoozed_until','reopened_at','reopen_reason')) = 9 as ok;
select 'duplicate_candidates statuses allow KEPT_SEPARATE / LINKED' as check,
       exists (select 1 from pg_constraint where conname = 'duplicate_candidates_status_check' and pg_get_constraintdef(oid) like '%KEPT_SEPARATE%' and pg_get_constraintdef(oid) like '%LINKED%') as ok;
select 'review + delivery functions exist' as check,
       (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname in ('crm_duplicate_summary','crm_duplicate_list','crm_duplicate_detail','crm_duplicate_decide','crm_repeat_enquiries','crm_delivery_overview','crm_record_delivery','crm_claim_mirror_retries','_merge_leads','_record_duplicate_candidate')) = 10 as ok;
select 'review RPCs: authenticated yes, anon no' as check,
       has_function_privilege('authenticated', 'public.crm_duplicate_decide(uuid,text,jsonb)', 'execute') and not has_function_privilege('anon', 'public.crm_duplicate_decide(uuid,text,jsonb)', 'execute')
       and has_function_privilege('authenticated', 'public.crm_duplicate_summary(text)', 'execute') and not has_function_privilege('anon', 'public.crm_duplicate_summary(text)', 'execute') as ok;
select 'delivery writers: service_role only' as check,
       has_function_privilege('service_role', 'public.crm_record_delivery(jsonb)', 'execute') and not has_function_privilege('authenticated', 'public.crm_record_delivery(jsonb)', 'execute') and not has_function_privilege('anon', 'public.crm_record_delivery(jsonb)', 'execute')
       and has_function_privilege('service_role', 'public.crm_claim_mirror_retries(integer)', 'execute') and not has_function_privilege('authenticated', 'public.crm_claim_mirror_retries(integer)', 'execute') as ok;
select 'internal helpers are not callable by API roles' as check,
       not has_function_privilege('authenticated', 'public._merge_leads(uuid,uuid,uuid,text,text)', 'execute') and not has_function_privilege('anon', 'public._merge_leads(uuid,uuid,uuid,text,text)', 'execute')
       and not has_function_privilege('authenticated', 'public._record_duplicate_candidate(uuid,uuid,text,text,text[],numeric)', 'execute') as ok;
select 'strict name matcher: spelling variants are NOT auto-matched, contained names are' as check,
       public._names_alike('Rahul Kumar Sharma', 'Rahul') and not public._names_alike('Rohit Sharma', 'Rohit Sharna') and not public._names_alike('Meena Kumar', 'Ravi Kumar') as ok;
select 'dashboard exposes unique/enquiry/repeat/pending keys' as check,
       (select (public.crm_dashboard_stats(now() - interval '1 day', now(), 'PRODUCTION')) ?& array['total_unique','total_enquiries','repeat_enquiries','rapid_repeats','pending_duplicates','needs_review']) as ok;
select 'no review item is left without a category / fingerprint' as check,
       not exists (select 1 from public.duplicate_candidates where category is null or fingerprint is null) as ok;
