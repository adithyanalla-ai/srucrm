-- 0024 — CRM-only website delivery (Formspree discontinued).   ADDITIVE and safe to re-run. Run AFTER 0023.
--
-- * Retires the Formspree MIRROR functions created in 0023 (functions only). No data is dropped: public.lead_delivery_status and every historical
--   webhook_events / lead row stay exactly as they are (history of earlier Formspree deliveries remains readable by administrators).
-- * Keeps and strengthens the website recovery path (0022 outbox → webhook_events → retry job): technical replays are now counted, successful
--   recoveries are timestamped, and administrators get a monitoring overview plus a controlled "retry now".
-- * Nothing here touches duplicate detection, Duplicate Review, applications or any other 0023 functionality.

drop function if exists public.crm_claim_mirror_retries(integer);
drop function if exists public.crm_record_delivery(jsonb);
drop function if exists public.crm_delivery_overview(integer);

alter table public.webhook_events add column if not exists replays integer not null default 0;        -- identical re-deliveries of the same event id that were ignored
alter table public.webhook_events add column if not exists last_replay_at timestamptz;
alter table public.webhook_events add column if not exists recovered_at timestamptz;                  -- set when the retry job (not the first attempt) finally ingested the event

-- A replay of an event id (technical redelivery) is counted, never re-processed. Service role only (called by the ingestion route).
create or replace function public.crm_webhook_note_replay(p_provider text, p_event_id text) returns void
language sql security definer set search_path = public as $$
  update public.webhook_events set replays = replays + 1, last_replay_at = now() where provider = p_provider and external_event_id = p_event_id
$$;

-- Marks an event as ingested by the retry job. Service role only.
create or replace function public.crm_webhook_mark_recovered(p_id uuid) returns void
language sql security definer set search_path = public as $$
  update public.webhook_events set recovered_at = now() where id = p_id
$$;

-- Sanitised failure class: the raw error text can carry database detail, so administrators only ever see a class.
create or replace function public._webhook_error_class(p_error text) returns text
language sql immutable as $$
  select case
    when p_error is null or p_error = '' then null
    when p_error ~* 'timeout|timed out|statement_timeout' then 'timeout'
    when p_error ~* 'schema cache|could not find the function|does not exist|undefined (function|column|table)|PGRST20' then 'schema_missing'
    when p_error ~* 'permission denied|not authori|row-level security|JWT' then 'permission'
    when p_error ~* 'fetch failed|network|ECONN|ENOTFOUND|socket' then 'network'
    when p_error ~* 'invalid|validation|violates|required|expected|too large|P0001' then 'validation'
    else 'unexpected' end
$$;

create or replace function public.crm_website_integration_overview(p_days integer default 30) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
begin
  perform public._require_admin();
  return jsonb_build_object(
    'since', since,
    'last_received_at', (select max(received_at) from public.webhook_events where provider = 'WEBSITE'),
    'last_processed_at', (select max(processed_at) from public.webhook_events where provider = 'WEBSITE' and status = 'PROCESSED'),
    'processed', (select count(*) from public.webhook_events where provider = 'WEBSITE' and status = 'PROCESSED' and received_at >= since),
    -- queued in the outbox / failed once and waiting for an automatic retry (or received but not yet finished for over 10 minutes)
    'pending_recovery', (select count(*) from public.webhook_events where provider = 'WEBSITE'
                          and ((status = 'FAILED' and next_retry_at is not null) or (status in ('RECEIVED', 'PROCESSING') and received_at < now() - interval '10 minutes'))),
    -- automatic retries exhausted: an administrator has to look at these
    'failed', (select count(*) from public.webhook_events where provider = 'WEBSITE' and status = 'FAILED' and next_retry_at is null),
    'last_recovery_at', (select max(recovered_at) from public.webhook_events where provider = 'WEBSITE'),
    'recovered', (select count(*) from public.webhook_events where provider = 'WEBSITE' and recovered_at >= since),
    'replays_ignored', (select coalesce(sum(replays), 0) from public.webhook_events where provider = 'WEBSITE' and received_at >= since),
    'double_submits_kept_uncounted', (select count(*) from public.lead_enquiries where channel = 'WEBSITE' and enquiry_kind = 'RAPID_REPEAT' and received_at >= since),
    'repeat_enquiries', (select count(*) from public.lead_enquiries where channel = 'WEBSITE' and enquiry_kind = 'REPEAT' and received_at >= since),
    'problems', coalesce((select jsonb_agg(x order by (x ->> 'received_at') desc) from (
        select jsonb_build_object('id', w.id, 'submission_id', w.external_event_id, 'event_type', w.event_type, 'status', w.status, 'attempts', w.attempts,
                                  'received_at', w.received_at, 'next_retry_at', w.next_retry_at, 'error_class', public._webhook_error_class(w.error)) x
          from public.webhook_events w
         where w.provider = 'WEBSITE' and ((w.status = 'FAILED') or (w.status in ('RECEIVED', 'PROCESSING') and w.received_at < now() - interval '10 minutes'))
         order by w.received_at desc limit 25) q), '[]'::jsonb));
end $$;

-- Administrator-controlled "retry now": makes failed website events due immediately (resetting the attempt budget). Processing stays idempotent by event id.
create or replace function public.crm_website_requeue(p_ids uuid[] default null) returns integer
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); n integer;
begin
  update public.webhook_events set status = 'FAILED', next_retry_at = now(), attempts = 0
   where provider = 'WEBSITE' and status in ('FAILED', 'RECEIVED', 'PROCESSING') and (p_ids is null or id = any (p_ids))
     and (status = 'FAILED' or received_at < now() - interval '10 minutes');
  get diagnostics n = row_count;
  perform public._audit(actor, 'WEBSITE_EVENTS_REQUEUED', 'webhook_events', coalesce(array_to_string(p_ids, ','), 'all'), jsonb_build_object('count', n));
  return n;
end $$;

revoke all on function public.crm_webhook_note_replay(text, text), public.crm_webhook_mark_recovered(uuid), public._webhook_error_class(text) from public, anon, authenticated, service_role;
grant execute on function public.crm_webhook_note_replay(text, text), public.crm_webhook_mark_recovered(uuid) to service_role;
revoke all on function public.crm_website_integration_overview(integer), public.crm_website_requeue(uuid[]) from public, anon;
grant execute on function public.crm_website_integration_overview(integer), public.crm_website_requeue(uuid[]) to authenticated;
