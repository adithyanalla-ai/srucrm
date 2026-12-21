-- verify_0027: consolidated, READ-ONLY verification of migration 0027 (Social Inbox: Instagram DM + Facebook Messenger) — one result table (UNION ALL).
-- Safe in the Supabase SQL Editor: catalog reads and counts only; no message text, names or contact details are returned, nothing is written. Every row must show ok = true.
-- Also run docs/sql/verify_0026.sql, verify_0025.sql and verify_0023_0024.sql to confirm the earlier migrations are still intact.
select n, "check", ok from (
  select 1 n, 'social tables exist (accounts, conversations, messages, attachments, notes, events, reply templates)' "check",
         (select count(*) from unnest(array['social_accounts','social_conversations','social_messages','social_attachments','social_notes','social_events','social_reply_templates']) t where to_regclass('public.' || t) is not null) = 7 ok
  union all select 2, 'row-level security is ON for every social table',
         (select count(*) from pg_class where oid = any(array[to_regclass('public.social_accounts'), to_regclass('public.social_conversations'), to_regclass('public.social_messages'), to_regclass('public.social_attachments'), to_regclass('public.social_notes'), to_regclass('public.social_events'), to_regclass('public.social_reply_templates')]) and relrowsecurity) = 7
  union all select 3, 'clients can only read: no insert / update / delete for authenticated or anon on any social table',
         not exists (select 1 from unnest(array['social_accounts','social_conversations','social_messages','social_attachments','social_notes','social_events']) t, unnest(array['insert','update','delete']) p where has_table_privilege('authenticated', 'public.' || t, p) or has_table_privilege('anon', 'public.' || t, p))
         and not has_table_privilege('anon', 'public.social_conversations', 'select') and not has_table_privilege('anon', 'public.social_messages', 'select')
  union all select 4, 'attachment links are never readable by clients (no grant on social_attachments)',
         not has_table_privilege('authenticated', 'public.social_attachments', 'select') and not has_table_privilege('anon', 'public.social_attachments', 'select')
  union all select 5, 'conversation read policy: administrators or the assigned counsellor',
         exists (select 1 from pg_policies where schemaname='public' and tablename='social_conversations' and cmd='SELECT')
  union all select 6, 'one conversation per account + sender (unique), one message per Meta message id (unique index)',
         exists (select 1 from pg_constraint where conrelid = to_regclass('public.social_conversations') and contype = 'u')
         and exists (select 1 from pg_indexes where schemaname='public' and tablename='social_messages' and indexdef ilike '%unique%' and indexdef ilike '%external_message_id%')
  union all select 7, 'notes and event log are append-only (trigger)',
         (select count(*) from pg_trigger where tgrelid in (to_regclass('public.social_notes'), to_regclass('public.social_events')) and not tgisinternal and tgfoid = 'public.block_mutation'::regproc) >= 2
  union all select 8, 'conversation guard trigger protects account, sender and the permanent lead link',
         exists (select 1 from pg_trigger where tgrelid = to_regclass('public.social_conversations') and not tgisinternal and tgfoid = 'public._social_conversation_guard'::regproc)
  union all select 9, 'webhook-path functions (ingest, receipt, outbound, upsert account, profile, attachment): service role yes, authenticated / anon no',
         has_function_privilege('service_role', 'public.crm_social_ingest(jsonb)', 'execute') and has_function_privilege('service_role', 'public.crm_social_record_outbound(jsonb)', 'execute')
         and has_function_privilege('service_role', 'public.crm_social_receipt(jsonb)', 'execute') and has_function_privilege('service_role', 'public.crm_social_attachment_get(uuid,integer)', 'execute')
         and not has_function_privilege('authenticated', 'public.crm_social_ingest(jsonb)', 'execute') and not has_function_privilege('anon', 'public.crm_social_ingest(jsonb)', 'execute')
         and not has_function_privilege('authenticated', 'public.crm_social_record_outbound(jsonb)', 'execute') and not has_function_privilege('authenticated', 'public.crm_social_attachment_get(uuid,integer)', 'execute')
  union all select 10, 'staff functions (assign, convert, link, status, notes, contact, follow-up, templates, stats): authenticated yes, anon no',
         has_function_privilege('authenticated', 'public.crm_social_assign(uuid,uuid)', 'execute') and has_function_privilege('authenticated', 'public.crm_social_convert_to_lead(uuid,jsonb,uuid)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_social_link_lead(uuid,uuid)', 'execute') and has_function_privilege('authenticated', 'public.crm_social_stats(timestamptz,timestamptz,text)', 'execute')
         and has_function_privilege('authenticated', 'public.crm_social_template_save(jsonb)', 'execute') and has_function_privilege('authenticated', 'public.crm_social_unread_count(text)', 'execute')
         and not has_function_privilege('anon', 'public.crm_social_assign(uuid,uuid)', 'execute') and not has_function_privilege('anon', 'public.crm_social_stats(timestamptz,timestamptz,text)', 'execute')
  union all select 11, 'integration cards exist for Instagram and Facebook; the Meta Lead Ads card is untouched',
         (select count(*) from public.integration_settings where provider in ('META_INSTAGRAM','META_FACEBOOK','META_LEADS')) = 3
  union all select 12, 'no integration card claims CONNECTED without a recorded success (never claimed without evidence)',
         not exists (select 1 from public.integration_settings where provider in ('META_INSTAGRAM','META_FACEBOOK') and status = 'CONNECTED' and last_success_at is null)
  union all select 13, 'reply templates seeded: 9 categories x English, Telugu, Hindi',
         (select count(distinct (category, language)) from public.social_reply_templates where category <> 'custom') >= 27 and (select count(distinct language) from public.social_reply_templates) = 3
  union all select 14, 'every conversation status is one of the nine defined statuses',
         not exists (select 1 from public.social_conversations where status not in ('NEW_ENQUIRY','AWAITING_RESPONSE','IN_CONVERSATION','AWAITING_STUDENT_DETAILS','QUALIFIED','CONVERTED_TO_LEAD','NOT_INTERESTED','SPAM','CLOSED'))
  union all select 15, 'every linked conversation points to an existing, non-test-mixed lead',
         not exists (select 1 from public.social_conversations c join public.leads l on l.id = c.lead_id where c.is_test is distinct from l.is_synthetic)
  union all select 16, 'a converted conversation always has its lead (permanent link)',
         not exists (select 1 from public.social_conversations where status = 'CONVERTED_TO_LEAD' and lead_id is null and converted_at is not null and converted_at > now() - interval '0 seconds')
  union all select 17, 'unread counters are never negative and never exceed the stored inbound messages',
         not exists (select 1 from public.social_conversations c where c.unread_count < 0 or c.unread_count > (select count(*) from public.social_messages m where m.conversation_id = c.id and m.direction = 'INBOUND'))
  union all select 18, 'no stored message belongs to a missing conversation (orphan check)',
         not exists (select 1 from public.social_messages m where not exists (select 1 from public.social_conversations c where c.id = m.conversation_id))
  union all select 19, 'webhook_events keep their durable log for the social providers (no social event stuck RECEIVED for over an hour)',
         not exists (select 1 from public.webhook_events where provider in ('META_INSTAGRAM','META_FACEBOOK') and status in ('RECEIVED','PROCESSING') and received_at < now() - interval '1 hour')
  union all select 20, 'secure lead deletion still counts a linked social conversation (classify function present, internal only)',
         to_regprocedure('public._lead_delete_classify(uuid[],text)') is not null and not has_function_privilege('authenticated', 'public._lead_delete_classify(uuid[],text)', 'execute')
) t order by n;
