-- 0013_fix_scoped_dashboard_functions.sql
-- Corrective, SELF-CONTAINED and idempotent. Brings ANY database that has migrations 0001-0011 (with or without a complete 0012) to the
-- state the deployed application requires. It re-creates everything 0012 intended, so you do NOT need to re-run 0012 first:
--   * the Production / Test / All scope helpers and the three-argument analytics functions
--       crm_dashboard_stats / crm_chart_data / crm_source_analytics / crm_campaign_performance / crm_team_performance (p_from, p_to, p_scope)
--     (the application calls them by NAMED arguments p_from, p_to, p_scope; PostgREST resolves them by those exact names),
--   * the two-argument originals (now "production leads only"),
--   * capacity enforcement for imports, the test-data flag, the cleanup preview/execute functions, the assignment audit,
--   * crm_schema_compat(): an admin-only, read-only compatibility report used by the application.
-- Nothing is truncated or deleted; auth users, profiles, settings, RLS, cron jobs and all lead data are untouched. Ends with a PostgREST reload.
--
-- Functions are DROPPED and re-created (not just "create or replace") so a pre-existing function with a different return type or
-- argument list can never make this script fail half-way. They are re-granted explicitly below. Nothing depends on these functions.

drop function if exists public.crm_dashboard_stats(timestamptz, timestamptz, text);
drop function if exists public.crm_chart_data(timestamptz, timestamptz, text);
drop function if exists public.crm_source_analytics(timestamptz, timestamptz, text);
drop function if exists public.crm_campaign_performance(timestamptz, timestamptz, text);
drop function if exists public.crm_team_performance(timestamptz, timestamptz, text);
drop function if exists public.crm_dashboard_stats(timestamptz, timestamptz);
drop function if exists public.crm_chart_data(timestamptz, timestamptz);
drop function if exists public.crm_source_analytics(timestamptz, timestamptz);
drop function if exists public.crm_campaign_performance(timestamptz, timestamptz);
drop function if exists public.crm_team_performance(timestamptz, timestamptz);

alter table public.import_batches add column if not exists is_test boolean not null default false;
alter table public.import_batches add column if not exists override_capacity boolean not null default false;
alter table public.import_batches add column if not exists test_cleaned_at timestamptz;
alter table public.import_batches add column if not exists test_cleaned_by uuid references public.user_profiles(id) on delete set null;
alter table public.import_batches add column if not exists test_cleanup_summary jsonb;
create index if not exists leads_test_idx on public.leads (id) where is_synthetic;

-- ───────────────────────── scope helpers ─────────────────────────
create or replace function public._scope_ok(p_test boolean, p_scope text) returns boolean
language sql immutable as $$
  select case upper(coalesce(p_scope, 'PRODUCTION')) when 'ALL' then true when 'TEST' then coalesce(p_test, false) else not coalesce(p_test, false) end
$$;
create or replace function public._lead_in_scope(p_lead uuid, p_scope text) returns boolean
language sql stable security invoker set search_path = public as $$
  select exists (select 1 from public.leads l where l.id = p_lead and public._scope_ok(l.is_synthetic, p_scope))
$$;

-- Test leads can never trigger outbound WhatsApp: enforced in the database as well as the API route.
create or replace function public._block_test_outbound() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.direction = 'OUTBOUND' and new.lead_id is not null and exists (select 1 from public.leads where id = new.lead_id and is_synthetic) then
    raise exception 'This is a test lead: outbound messages are disabled' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists trg_block_test_outbound on public.whatsapp_messages;
create trigger trg_block_test_outbound before insert on public.whatsapp_messages for each row execute function public._block_test_outbound();

-- ───────────────────────── dashboard KPIs: current state vs cumulative funnel, with a scope filter ─────────────────────────

-- Keys (all computed for leads CREATED in the selected period unless stated):
--   CURRENT STATE (right now):  total_unique, current_assigned, current_unassigned_open, current_unassigned_closed, current_open, current_closed,
--                               current_new_stage, current_interested, current_qualified   (current_* stage counts are stage-now, period-independent)
--   CUMULATIVE FUNNEL (ever reached): contacted, interested, qualified, applications, confirmed
--   ACTIVITY IN PERIOD: total_enquiries, duplicate_enquiries, assignment_events (distinct leads given an owner in the period), new_today
-- Legacy keys (assigned, unassigned, uncontacted, closed, all_*, followups_*, overdue, needs_review) are kept for existing consumers.
create or replace function public.crm_dashboard_stats(p_from timestamptz, p_to timestamptz, p_scope text) returns jsonb
language sql stable security invoker set search_path = public as $$
  with day0 as (select public._ist_day_start() as s),
  all_l as (select * from public.leads where deleted_at is null and public._scope_ok(is_synthetic, p_scope)),
  c as (select * from all_l where created_at >= p_from and created_at < p_to),
  fu as (select f.scheduled_at from public.follow_ups f where f.status = 'PENDING' and public._lead_in_scope(f.lead_id, p_scope))
  select jsonb_build_object(
    'scope', upper(coalesce(p_scope, 'PRODUCTION')),
    'total_unique', (select count(*) from c),
    'total_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and public._lead_in_scope(e.lead_id, p_scope)),
    'duplicate_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and e.was_duplicate and public._lead_in_scope(e.lead_id, p_scope)),
    'new_today', (select count(*) from all_l l, day0 where l.created_at >= day0.s),
    'assigned_today', (select count(*) from all_l l, day0 where l.assigned_at >= day0.s),
    'assignment_events', (select count(distinct a.lead_id) from public.lead_assignments a join all_l l on l.id = a.lead_id where a.assigned_to is not null and a.assigned_at >= p_from and a.assigned_at < p_to),
    'current_assigned', (select count(*) from c where assigned_to is not null),
    'current_unassigned_open', (select count(*) from c where assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_unassigned_closed', (select count(*) from c where assigned_to is null and stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_open', (select count(*) from c where stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_closed', (select count(*) from c where stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_new_stage', (select count(*) from c where stage = 'NEW_LEAD'),
    'unassigned', (select count(*) from all_l where assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'assigned', (select count(*) from c where assigned_to is not null),
    'all_assigned', (select count(*) from all_l where assigned_to is not null),
    'uncontacted', (select count(*) from all_l where assigned_to is not null and stage = 'NEW_LEAD'),
    'contacted', (select count(*) from c where first_contacted_at is not null),
    'interested', (select count(*) from c where first_interested_at is not null),
    'qualified', (select count(*) from c where first_qualified_at is not null),
    'followups_today', (select count(*) from fu, day0 where scheduled_at >= greatest(day0.s, now()) and scheduled_at < day0.s + interval '1 day'),
    'overdue', (select count(*) from fu where scheduled_at < now()),
    'applications', (select count(*) from c where application_submitted_at is not null),
    'confirmed', (select count(*) from c where admission_confirmed_at is not null),
    'closed', (select count(*) from c where stage in ('NOT_INTERESTED','NOT_ELIGIBLE','INVALID_LEAD','CLOSED')),
    'current_interested', (select count(*) from all_l where stage = 'INTERESTED'),
    'current_qualified', (select count(*) from all_l where stage = 'QUALIFIED'),
    'all_applications', (select count(*) from all_l where application_submitted_at is not null),
    'all_confirmed', (select count(*) from all_l where admission_confirmed_at is not null),
    'needs_review', (select count(*) from all_l where needs_review)
  )
$$;

create or replace function public.crm_chart_data(p_from timestamptz, p_to timestamptz, p_scope text) returns jsonb
language sql stable security invoker set search_path = public as $$
  with c as (select * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to and public._scope_ok(is_synthetic, p_scope))
  select jsonb_build_object(
    'trend', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'leads', n) order by d) from (
        select to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as d, count(*) as n from c group by 1) t), '[]'::jsonb),
    'enquiry_trend', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'enquiries', n) order by d) from (
        select to_char(received_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as d, count(*) as n from public.lead_enquiries
         where received_at >= p_from and received_at < p_to and public._lead_in_scope(lead_id, p_scope) group by 1) t), '[]'::jsonb),
    'by_source', coalesce((select jsonb_agg(jsonb_build_object('source', acquisition_source, 'count', n)) from (
        select acquisition_source, count(*) n from c group by 1) t), '[]'::jsonb),
    'funnel', jsonb_build_array(
        jsonb_build_object('stage', 'Leads', 'count', (select count(*) from c)),
        jsonb_build_object('stage', 'Contacted', 'count', (select count(*) from c where first_contacted_at is not null)),
        jsonb_build_object('stage', 'Interested', 'count', (select count(*) from c where first_interested_at is not null)),
        jsonb_build_object('stage', 'Qualified', 'count', (select count(*) from c where first_qualified_at is not null)),
        jsonb_build_object('stage', 'Applications', 'count', (select count(*) from c where application_submitted_at is not null)),
        jsonb_build_object('stage', 'Confirmed', 'count', (select count(*) from c where admission_confirmed_at is not null))),
    'courses', coalesce((select jsonb_agg(jsonb_build_object('name', programme, 'count', n) order by n desc) from (
        select coalesce(programme, 'Not specified') as programme, count(*) n from c group by 1 order by 2 desc limit 15) t), '[]'::jsonb),
    'states', coalesce((select jsonb_agg(jsonb_build_object('name', st, 'count', n) order by n desc) from (
        select coalesce(state, 'Not specified') as st, count(*) n from c group by 1 order by 2 desc limit 15) t), '[]'::jsonb),
    'districts', coalesce((select jsonb_agg(jsonb_build_object('name', dn, 'state', st, 'count', n) order by n desc) from (
        select coalesce(district, 'Not specified') as dn, state as st, count(*) n from c group by 1, 2 order by 3 desc limit 15) t), '[]'::jsonb)
  )
$$;
create or replace function public.crm_source_analytics(p_from timestamptz, p_to timestamptz, p_scope text) returns jsonb
language sql stable security invoker set search_path = public as $$
  with enq as (
    select e.acquisition_source as src, lower(coalesce(e.platform, l.acquisition_platform)) as plat, e.was_duplicate, e.lead_id
      from public.lead_enquiries e join public.leads l on l.id = e.lead_id
     where e.received_at >= p_from and e.received_at < p_to and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope)),
  lds as (select acquisition_source as src, lower(acquisition_platform) as plat, * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to and public._scope_ok(is_synthetic, p_scope)),
  keyed as (
    select case when src = 'META' and plat in ('facebook','fb') then 'FACEBOOK' when src = 'META' and plat in ('instagram','ig') then 'INSTAGRAM'
                when src = 'META' then 'META_OTHER' else src::text end as k, * from lds),
  ekeyed as (
    select case when src = 'META' and plat in ('facebook','fb') then 'FACEBOOK' when src = 'META' and plat in ('instagram','ig') then 'INSTAGRAM'
                when src = 'META' then 'META_OTHER' else src::text end as k, * from enq)
  select coalesce(jsonb_agg(jsonb_build_object(
      'key', k,
      'total_enquiries', coalesce((select count(*) from ekeyed e where e.k = ks.k), 0),
      'unique_leads', coalesce((select count(*) from keyed x where x.k = ks.k), 0),
      'duplicate_enquiries', coalesce((select count(*) from ekeyed e where e.k = ks.k and e.was_duplicate), 0),
      'contacted', (select count(*) from keyed x where x.k = ks.k and x.first_contacted_at is not null),
      'interested', (select count(*) from keyed x where x.k = ks.k and x.first_interested_at is not null),
      'qualified', (select count(*) from keyed x where x.k = ks.k and x.first_qualified_at is not null),
      'applications', (select count(*) from keyed x where x.k = ks.k and x.application_submitted_at is not null),
      'confirmed', (select count(*) from keyed x where x.k = ks.k and x.admission_confirmed_at is not null)
    ) order by k), '[]'::jsonb)
  from (select distinct k from keyed union select distinct k from ekeyed) ks
$$;
create or replace function public.crm_campaign_performance(p_from timestamptz, p_to timestamptz, p_scope text) returns jsonb
language sql stable security invoker set search_path = public as $$
  with c as (select coalesce(campaign_name, '(no campaign)') as campaign, * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to and public._scope_ok(is_synthetic, p_scope)),
  agg as (
    select campaign, acquisition_source::text as src, count(*) as leads,
           count(*) filter (where first_contacted_at is not null) as contacted,
           count(*) filter (where first_interested_at is not null) as interested,
           count(*) filter (where first_qualified_at is not null) as qualified,
           count(*) filter (where application_submitted_at is not null) as applications,
           count(*) filter (where admission_confirmed_at is not null) as confirmed
      from c group by 1, 2)
  select coalesce(jsonb_agg(jsonb_build_object(
    'campaign', a.campaign, 'source', a.src, 'leads', a.leads, 'contacted', a.contacted, 'interested', a.interested, 'qualified', a.qualified,
    'applications', a.applications, 'confirmed', a.confirmed,
    'spend', s.spend,
    'cost_per_lead', case when s.spend is not null and a.leads > 0 then round(s.spend / a.leads, 2) end,
    'cost_per_qualified', case when s.spend is not null and a.qualified > 0 then round(s.spend / a.qualified, 2) end,
    'cost_per_admission', case when s.spend is not null and a.confirmed > 0 then round(s.spend / a.confirmed, 2) end
  ) order by a.leads desc), '[]'::jsonb)
  from agg a
  left join lateral (
    select sum(m.spend) as spend from public.advertising_metrics m
     where m.verified and m.campaign_name = a.campaign and m.metric_date >= (p_from at time zone 'Asia/Kolkata')::date and m.metric_date < (p_to at time zone 'Asia/Kolkata')::date + 1
     having count(*) > 0) s on true
$$;
create or replace function public.crm_team_performance(p_from timestamptz, p_to timestamptz, p_scope text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(row_to_json(t)::jsonb order by t.full_name) from (
    select p.id, p.full_name, p.is_active,
      (select count(distinct a.lead_id) from public.lead_assignments a where a.assigned_to = p.id and public._lead_in_scope(a.lead_id, p_scope) and a.assigned_at >= p_from and a.assigned_at < p_to) as leads_assigned,
      (select count(distinct c.lead_id) from public.call_logs c where c.counsellor_id = p.id and public._lead_in_scope(c.lead_id, p_scope) and c.called_at >= p_from and c.called_at < p_to) as leads_attempted,
      (select count(distinct c.lead_id) from public.call_logs c where c.counsellor_id = p.id and public._lead_in_scope(c.lead_id, p_scope) and c.outcome = 'CONNECTED' and c.called_at >= p_from and c.called_at < p_to) as leads_contacted,
      (select count(*) from public.call_logs c where c.counsellor_id = p.id and public._lead_in_scope(c.lead_id, p_scope) and c.called_at >= p_from and c.called_at < p_to) as contact_attempts,
      (select count(*) from public.call_logs c where c.counsellor_id = p.id and public._lead_in_scope(c.lead_id, p_scope) and c.outcome = 'CONNECTED' and c.called_at >= p_from and c.called_at < p_to) as successful_connections,
      (select round(avg(extract(epoch from (a.first_contact_at - a.assigned_at)))) from public.lead_assignments a
        where a.assigned_to = p.id and public._lead_in_scope(a.lead_id, p_scope) and a.first_contact_at is not null and a.assigned_at >= p_from and a.assigned_at < p_to) as avg_first_response_seconds,
      (select count(*) from public.follow_ups f where f.completed_by = p.id and public._lead_in_scope(f.lead_id, p_scope) and f.completed_at >= p_from and f.completed_at < p_to) as followups_completed,
      (select count(*) from public.follow_ups f where f.counsellor_id = p.id and public._lead_in_scope(f.lead_id, p_scope) and f.status = 'PENDING' and f.scheduled_at < now()) as overdue_followups,
      (select count(distinct h.lead_id) from public.lead_status_history h where h.changed_by = p.id and public._lead_in_scope(h.lead_id, p_scope) and h.new_stage = 'INTERESTED' and h.created_at >= p_from and h.created_at < p_to) as interested_students,
      (select count(distinct h.lead_id) from public.lead_status_history h where h.changed_by = p.id and public._lead_in_scope(h.lead_id, p_scope) and h.new_stage = 'QUALIFIED' and h.created_at >= p_from and h.created_at < p_to) as qualified_students,
      (select count(distinct h.lead_id) from public.lead_status_history h where h.changed_by = p.id and public._lead_in_scope(h.lead_id, p_scope) and h.new_stage = 'APPLICATION_SUBMITTED' and h.created_at >= p_from and h.created_at < p_to) as applications,
      (select count(*) from public.admissions ad where ad.credited_counsellor_id = p.id and public._lead_in_scope(ad.lead_id, p_scope) and ad.status = 'VERIFIED' and ad.verified_at >= p_from and ad.verified_at < p_to) as confirmed_admissions
    from public.user_profiles p where p.role = 'COUNSELLOR') t), '[]'::jsonb);
end $$;

-- The original two-argument signatures stay (they now mean "production leads only"), so existing callers and re-runs of 0008 keep working.
create or replace function public.crm_dashboard_stats(p_from timestamptz, p_to timestamptz) returns jsonb language sql stable security invoker set search_path = public as $$ select public.crm_dashboard_stats(p_from, p_to, 'PRODUCTION') $$;
create or replace function public.crm_chart_data(p_from timestamptz, p_to timestamptz) returns jsonb language sql stable security invoker set search_path = public as $$ select public.crm_chart_data(p_from, p_to, 'PRODUCTION') $$;
create or replace function public.crm_source_analytics(p_from timestamptz, p_to timestamptz) returns jsonb language sql stable security invoker set search_path = public as $$ select public.crm_source_analytics(p_from, p_to, 'PRODUCTION') $$;
create or replace function public.crm_campaign_performance(p_from timestamptz, p_to timestamptz) returns jsonb language sql stable security invoker set search_path = public as $$ select public.crm_campaign_performance(p_from, p_to, 'PRODUCTION') $$;
create or replace function public.crm_team_performance(p_from timestamptz, p_to timestamptz) returns jsonb language sql stable security invoker set search_path = public as $$ select public.crm_team_performance(p_from, p_to, 'PRODUCTION') $$;

revoke execute on function public._scope_ok(boolean, text), public._lead_in_scope(uuid, text), public._block_test_outbound(),
  public.crm_dashboard_stats(timestamptz, timestamptz, text), public.crm_chart_data(timestamptz, timestamptz, text),
  public.crm_source_analytics(timestamptz, timestamptz, text), public.crm_campaign_performance(timestamptz, timestamptz, text),
  public.crm_team_performance(timestamptz, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function public._scope_ok(boolean, text), public._lead_in_scope(uuid, text) to authenticated, service_role;
grant execute on function public.crm_dashboard_stats(timestamptz, timestamptz, text), public.crm_chart_data(timestamptz, timestamptz, text),
  public.crm_source_analytics(timestamptz, timestamptz, text), public.crm_campaign_performance(timestamptz, timestamptz, text),
  public.crm_team_performance(timestamptz, timestamptz, text) to authenticated;
grant execute on function public.crm_dashboard_stats(timestamptz, timestamptz, text) to service_role;
-- two-argument (legacy / production-only) signatures: same grants as migration 0008
revoke execute on function public.crm_dashboard_stats(timestamptz, timestamptz), public.crm_chart_data(timestamptz, timestamptz),
  public.crm_source_analytics(timestamptz, timestamptz), public.crm_campaign_performance(timestamptz, timestamptz),
  public.crm_team_performance(timestamptz, timestamptz) from public, anon;
grant execute on function public.crm_dashboard_stats(timestamptz, timestamptz), public.crm_chart_data(timestamptz, timestamptz),
  public.crm_source_analytics(timestamptz, timestamptz), public.crm_campaign_performance(timestamptz, timestamptz),
  public.crm_team_performance(timestamptz, timestamptz) to authenticated, service_role;

-- ───────────────────────── import: capacity enforcement + test flag ─────────────────────────
create or replace function public._import_has_capacity(p_counsellor uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= public._ist_day_start()) < p.daily_capacity
                     from public.user_profiles p where p.id = p_counsellor and p.role = 'COUNSELLOR' and p.is_active and p.is_available), false)
$$;
revoke execute on function public._import_has_capacity(uuid) from public, anon, authenticated;

create or replace function public.crm_import_configure(p_batch uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.import_batches%rowtype; src text; dm text; am text; at_id uuid;
begin
  perform public._require_admin();
  select * into b from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Import not found' using errcode = 'P0001'; end if;
  if b.status not in ('UPLOADED', 'VALIDATED') then raise exception 'This import has already started and can no longer be reconfigured' using errcode = 'P0001'; end if;
  src := coalesce(nullif(trim(p ->> 'source_category'), ''), 'Bulk Import');
  if src not in ('Educational Expo', 'College Visit', 'Offline Enquiry', 'Telecalling Database', 'Referral', 'Bulk Import', 'Other') then
    raise exception 'Unknown import source category' using errcode = 'P0001';
  end if;
  dm := coalesce(p ->> 'duplicate_mode', 'MATCH');
  am := coalesce(p ->> 'assignment_mode', 'NONE');
  if dm not in ('MATCH', 'SKIP') then raise exception 'Unknown duplicate mode' using errcode = 'P0001'; end if;
  if am not in ('NONE', 'SINGLE', 'AUTO', 'COLUMN') then raise exception 'Unknown assignment mode' using errcode = 'P0001'; end if;
  at_id := nullif(p ->> 'assign_to', '')::uuid;
  if am = 'SINGLE' and not exists (select 1 from public.user_profiles where id = at_id and role = 'COUNSELLOR' and is_active) then
    raise exception 'Choose an active counsellor to assign the new leads to' using errcode = 'P0001';
  end if;
  update public.import_batches set
    mapping = coalesce(p -> 'mapping', mapping), source_category = src,
    campaign_name = left(nullif(trim(p ->> 'campaign_name'), ''), 200),
    admission_year = coalesce(nullif(p ->> 'admission_year', '')::int, 2027),
    duplicate_mode = dm, assignment_mode = am, assign_to = case when am = 'SINGLE' then at_id end,
    consent_confirmed = coalesce((p ->> 'consent_confirmed')::boolean, false),
    is_test = coalesce((p ->> 'is_test')::boolean, false), override_capacity = coalesce((p ->> 'override_capacity')::boolean, false),
    status = 'UPLOADED', updated_at = now()
  where id = p_batch;
  -- changing the mapping / options invalidates earlier validation; rows that already ran are never touched
  update public.import_rows set status = 'PENDING', data = '{}', errors = '[]', warnings = '[]', match_kind = null, existing_lead_id = null,
         in_file_dup_of = null, assignee_id = null
   where batch_id = p_batch and status in ('VALID', 'INVALID', 'PENDING');
  perform public._import_recount(p_batch);
  return jsonb_build_object('ok', true);
end $$;
create or replace function public.crm_import_process_chunk(p_batch uuid, p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  actor uuid := public._require_admin();
  b public.import_batches%rowtype; r record; d jsonb; res jsonb; payload jsonb; ext text;
  lid uuid; lcode text; is_new boolean; v_flagged boolean; counsellor uuid; stg public.lead_stage; rk int;
  did int := 0; v_cap_hit boolean; remaining int; was_dup boolean; warns jsonb; asg boolean; rec record;
begin
  p_limit := least(greatest(coalesce(p_limit, 100), 1), 200);
  select * into b from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Import not found' using errcode = 'P0001'; end if;
  if b.status in ('COMPLETED', 'COMPLETED_WITH_ERRORS') then   -- a late / repeated call after completion is harmless
    return jsonb_build_object('processed', 0, 'remaining', 0, 'status', b.status, 'total_rows', b.total_rows, 'processed_rows', b.processed_rows,
      'created', b.created_count, 'repeat_enquiries', b.repeat_count, 'skipped', b.skipped_count, 'failed', b.failed_count, 'assigned', b.assigned_count);
  end if;
  if b.status not in ('VALIDATED', 'PROCESSING') then raise exception 'This import is not ready to process (status %)', b.status using errcode = 'P0001'; end if;
  if not b.consent_confirmed then raise exception 'Confirm that you are permitted to hold and contact these students before importing' using errcode = 'P0001'; end if;
  if b.status = 'VALIDATED' then update public.import_batches set status = 'PROCESSING', updated_at = now() where id = p_batch; end if;

  for r in select * from public.import_rows where batch_id = p_batch and status = 'VALID' order by row_no limit p_limit for update skip locked loop
    did := did + 1; d := r.data; warns := r.warnings; asg := false; v_flagged := false;
    begin
      ext := 'import:' || p_batch::text || ':' || r.row_no::text;
      if b.is_test and r.match_kind in ('EXISTING', 'REVIEW') and not exists (select 1 from public.leads where id = r.existing_lead_id and is_synthetic) then
        -- a TEST import must never touch (or flag) a genuine student
        update public.import_rows set status = 'SKIPPED', result = 'SKIPPED_EXISTING', lead_id = r.existing_lead_id, raw = '[]', data = '{}', processed_at = now() where batch_id = p_batch and row_no = r.row_no;
        continue;
      end if;
      if b.duplicate_mode = 'SKIP' and r.match_kind = 'EXISTING' then
        update public.import_rows set status = 'SKIPPED', result = 'SKIPPED_EXISTING', lead_id = r.existing_lead_id, raw = '[]', data = '{}', processed_at = now() where batch_id = p_batch and row_no = r.row_no;
        continue;
      end if;
      if b.duplicate_mode = 'SKIP' and r.in_file_dup_of is not null then
        update public.import_rows set status = 'SKIPPED', result = 'SKIPPED_IN_FILE', raw = '[]', data = '{}', processed_at = now() where batch_id = p_batch and row_no = r.row_no;
        continue;
      end if;
      stg := coalesce(nullif(d ->> 'stage', ''), 'NEW_LEAD')::public.lead_stage;
      if stg not in ('NEW_LEAD', 'CONTACTED', 'INTERESTED', 'QUALIFIED', 'NOT_INTERESTED', 'NOT_ELIGIBLE', 'INVALID_LEAD') then
        raise exception 'Status % cannot be set by import', stg using errcode = 'P0001';
      end if;
      payload := (d - 'stage' - 'assignee' - 'remarks' - 'profile' - 'consent') || jsonb_build_object(
        'channel', 'IMPORT', 'acquisition_source', 'IMPORT', 'external_id', ext, 'enquiry_type', 'BULK_IMPORT',
        'admission_year', b.admission_year, 'campaign_name', coalesce(nullif(d ->> 'campaign_name', ''), b.campaign_name),
        'consent', coalesce((d ->> 'consent')::boolean, false),
        'consent_text', 'Imported by an administrator (' || b.source_category || '); consent status as stated in the source file');
      res := public._ingest_core(payload, actor, false);
      lid := (res ->> 'lead_id')::uuid; is_new := coalesce((res ->> 'is_new')::boolean, false);
      v_flagged := coalesce((res ->> 'flagged_for_review')::boolean, false);

      if coalesce((res ->> 'duplicate_event')::boolean, false) then
        -- replay of a row that already ran in an earlier (interrupted) call: record what happened, create nothing
        select e.was_duplicate into was_dup from public.lead_enquiries e where e.channel = 'IMPORT' and e.external_id = ext;
        select lead_code into lcode from public.leads where id = lid;
        update public.import_rows set status = 'DONE', result = case when coalesce(was_dup, false) then 'MATCHED' else 'NEW' end, lead_id = lid, lead_code = lcode,
               raw = '[]', data = '{}', processed_at = now(), attempts = attempts + 1 where batch_id = p_batch and row_no = r.row_no;
        continue;
      end if;
      lcode := res ->> 'lead_code';

      -- provenance on the enquiry event; for NEW leads also on the lead itself (set once, never overwritten)
      update public.lead_enquiries set source_detail = b.source_category, import_batch_id = p_batch where id = (res ->> 'enquiry_id')::uuid;
      -- bulk imports must not flood inboxes: the core notifies per lead, we send one summary at the end instead
      delete from public.notifications where lead_id = lid and kind in ('NEW_LEAD', 'REENQUIRY') and created_at = now();
      if is_new then
        update public.leads set source_detail = b.source_category, import_batch_id = p_batch, profile = coalesce(d -> 'profile', '{}'), is_synthetic = b.is_test where id = lid;
        if stg <> 'NEW_LEAD' then
          rk := case stg when 'CONTACTED' then 1 when 'INTERESTED' then 2 when 'QUALIFIED' then 3 else 0 end;
          update public.leads set stage = stg, version = version + 1,
                 first_contacted_at = case when rk >= 1 then now() end, first_interested_at = case when rk >= 2 then now() end,
                 first_qualified_at = case when rk >= 3 then now() end,
                 closure_reason = case when public._is_closed(stg) then 'Imported with status ' || stg::text end,
                 closed_at = case when public._is_closed(stg) then now() end
           where id = lid;
          insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note, reason)
          values (lid, 'NEW_LEAD', stg, actor, 'Status set by bulk import ' || b.batch_code, case when public._is_closed(stg) then 'Imported with status ' || stg::text end);
        end if;
        -- assignment: only ever for leads created by this import, never for existing leads
        begin
          counsellor := case b.assignment_mode when 'SINGLE' then b.assign_to when 'COLUMN' then r.assignee_id when 'AUTO' then public._import_pick_counsellor() end;
          v_cap_hit := false;
          if counsellor is not null and b.assignment_mode <> 'AUTO' and not b.override_capacity and not public._import_has_capacity(counsellor) then
            -- the chosen counsellor has no daily capacity left: the lead stays unassigned (explicit override required to exceed capacity)
            v_cap_hit := true; counsellor := null;
            warns := warns || to_jsonb('Left unassigned: the counsellor has reached the daily capacity (or is unavailable)'::text);
          end if;
          if counsellor is not null then
            perform public._assign_one(lid, counsellor, actor, 'IMPORT', 'Assigned by bulk import ' || b.batch_code);
            delete from public.notifications where lead_id = lid and kind = 'LEAD_ASSIGNED';
            asg := true;
          elsif b.assignment_mode in ('AUTO', 'COLUMN') and not v_cap_hit then
            warns := warns || to_jsonb('Left unassigned: ' || case when b.assignment_mode = 'AUTO' then 'no available counsellor under daily capacity' else 'no counsellor in the file' end);
          end if;
        exception when others then
          warns := warns || to_jsonb('Left unassigned: counsellor not active and available'::text);
        end;
      else
        -- repeat enquiry on an existing student: only add profile keys that are still missing
        update public.leads set profile = coalesce(d -> 'profile', '{}') || profile where id = lid and d ? 'profile';
      end if;
      if nullif(trim(coalesce(d ->> 'remarks', '')), '') is not null then
        insert into public.lead_notes (lead_id, author_id, body) values (lid, actor, left('Import remark: ' || trim(d ->> 'remarks'), 5000));
      end if;

      update public.import_rows set status = 'DONE', result = case when is_new then 'NEW' else 'MATCHED' end, flagged = v_flagged, assigned = asg, lead_id = lid,
             lead_code = lcode, warnings = warns, raw = '[]', data = '{}', error = null, processed_at = now(), attempts = attempts + 1
       where batch_id = p_batch and row_no = r.row_no;
    exception when others then
      update public.import_rows set status = 'FAILED', result = 'FAILED', error = left(sqlerrm, 300), attempts = attempts + 1, processed_at = now()
       where batch_id = p_batch and row_no = r.row_no;
    end;
  end loop;

  perform public._import_recount(p_batch);
  select count(*) into remaining from public.import_rows where batch_id = p_batch and status = 'VALID';
  if remaining = 0 then
    select * into b from public.import_batches where id = p_batch;
    if b.status = 'PROCESSING' then
      update public.import_batches set status = case when failed_count > 0 then 'COMPLETED_WITH_ERRORS' else 'COMPLETED' end,
             completed_at = now(), purge_after = now() + interval '30 days' where id = p_batch;
      select * into b from public.import_batches where id = p_batch;
      perform public._audit(actor, 'LEADS_IMPORTED', 'import_batch', p_batch::text,
        jsonb_build_object('batch', b.batch_code, 'created', b.created_count, 'repeat_enquiries', b.repeat_count, 'skipped', b.skipped_count, 'failed', b.failed_count));
      perform public._notify(actor, 'IMPORT_DONE', 'Lead import finished', b.created_count || ' new, ' || b.repeat_count || ' repeat enquiries, ' || b.failed_count || ' failed (' || b.batch_code || ')',
                             null, '/admin/import-history', 'import:' || p_batch::text);
      for rec in select l.assigned_to as uid, count(*) as n from public.leads l where l.import_batch_id = p_batch and l.assigned_to is not null group by l.assigned_to loop
        perform public._notify(rec.uid, 'LEAD_ASSIGNED', rec.n || ' new leads assigned to you', 'From the ' || b.source_category || ' import', null, '/counsellor/leads', 'importasg:' || p_batch::text || ':' || rec.uid::text);
      end loop;
    end if;
  end if;
  return (select jsonb_build_object('processed', did, 'remaining', remaining, 'status', status, 'total_rows', total_rows, 'processed_rows', processed_rows,
            'created', created_count, 'repeat_enquiries', repeat_count, 'skipped', skipped_count, 'failed', failed_count, 'assigned', assigned_count)
          from public.import_batches where id = p_batch);
end $$;
-- ───────────────────────── administrator test-data flag for an import batch ─────────────────────────
-- Marks (or un-marks) every lead that was CREATED by the batch as test data. Flagged leads are excluded from production KPIs and cannot be messaged.
create or replace function public.crm_set_batch_test_flag(p_batch uuid, p_is_test boolean) returns integer
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); n integer;
begin
  perform 1 from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Import not found' using errcode = 'P0001'; end if;
  update public.import_batches set is_test = p_is_test, updated_at = now() where id = p_batch;
  update public.leads set is_synthetic = p_is_test, version = version + 1 where import_batch_id = p_batch and deleted_at is null and is_synthetic is distinct from p_is_test;
  get diagnostics n = row_count;
  perform public._audit(actor, case when p_is_test then 'BATCH_MARKED_TEST' else 'BATCH_UNMARKED_TEST' end, 'import_batch', p_batch::text, jsonb_build_object('leads', n));
  return n;
end $$;

-- ───────────────────────── test-data cleanup ─────────────────────────
-- A lead is ELIGIBLE only when ALL of these hold (a name prefix alone is never enough):
--   1. it was created by the selected import batch                         (leads.import_batch_id)
--   2. its name starts with TEST                                          (TEST Student 001, TEST-…)
--   3. a note on it contains the marker "TEST DATA … DO NOT CONTACT"
--   4. its e-mail is empty or on a reserved example domain                 (example.com / .org / .net)
-- and it is EXCLUDED (reported for manual review, never deleted) when it has a verified/confirmed admission, an enquiry that did not come from
-- this batch (a genuine enquiry), or an inbound WhatsApp message.
create or replace function public._test_cleanup_classify(p_batch uuid) returns table (lead_id uuid, lead_code text, eligible boolean, reasons text[])
language sql stable security definer set search_path = public as $$
  with cand as (
    select l.id, l.lead_code,
      (l.full_name ~* '^\s*test([^[:alpha:]]|$)') as name_ok,
      exists (select 1 from public.lead_notes n where n.lead_id = l.id and n.body ~* 'TEST\s+DATA.{0,6}DO\s+NOT\s+CONTACT') as note_ok,
      (l.email is null or l.email ~* '@example\.(com|org|net)$') as email_ok,
      array_remove(array[
        case when l.admission_confirmed_at is not null or exists (select 1 from public.admissions a where a.lead_id = l.id and a.status = 'VERIFIED') then 'verified or confirmed admission' end,
        case when exists (select 1 from public.lead_enquiries e where e.lead_id = l.id and e.import_batch_id is distinct from p_batch) then 'has an enquiry that did not come from this import' end,
        case when exists (select 1 from public.whatsapp_messages m where m.lead_id = l.id and m.direction = 'INBOUND') then 'has an inbound WhatsApp message' end
      ], null) as excl
    from public.leads l where l.import_batch_id = p_batch and l.deleted_at is null)
  select c.id, c.lead_code, (c.name_ok and c.note_ok and c.email_ok and cardinality(c.excl) = 0),
         case when not (c.name_ok and c.note_ok and c.email_ok) then array['does not carry every test-data marker'] else c.excl end
    from cand c
$$;

create or replace function public.crm_test_cleanup_preview(p_batch uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b public.import_batches%rowtype; ids uuid[]; r jsonb;
begin
  perform public._require_admin();
  select * into b from public.import_batches where id = p_batch;
  if not found then raise exception 'Import not found' using errcode = 'P0001'; end if;
  select coalesce(array_agg(lead_id) filter (where eligible), '{}') into ids from public._test_cleanup_classify(p_batch);
  r := jsonb_build_object(
    'batch', jsonb_build_object('id', b.id, 'batch_code', b.batch_code, 'file_name', b.file_name, 'source_category', b.source_category, 'campaign_name', b.campaign_name,
                                'created_at', b.created_at, 'status', b.status, 'is_test', b.is_test, 'test_cleaned_at', b.test_cleaned_at),
    'leads_in_batch', (select count(*) from public.leads where import_batch_id = p_batch and deleted_at is null),
    'eligible_leads', cardinality(ids),
    'not_test_like', (select count(*) from public._test_cleanup_classify(p_batch) where not eligible and reasons = array['does not carry every test-data marker']),
    'needs_manual_review', coalesce((select jsonb_agg(jsonb_build_object('lead_code', lead_code, 'reasons', reasons) order by lead_code) from public._test_cleanup_classify(p_batch)
                                      where not eligible and reasons <> array['does not carry every test-data marker']), '[]'::jsonb),
    'will_delete', jsonb_build_object(
      'leads', cardinality(ids),
      'enquiries', (select count(*) from public.lead_enquiries where lead_id = any (ids)),
      'assignments', (select count(*) from public.lead_assignments where lead_id = any (ids)),
      'call_logs', (select count(*) from public.call_logs where lead_id = any (ids)),
      'follow_ups', (select count(*) from public.follow_ups where lead_id = any (ids)),
      'status_history', (select count(*) from public.lead_status_history where lead_id = any (ids)),
      'activities', (select count(*) from public.lead_activities where lead_id = any (ids)),
      'notes', (select count(*) from public.lead_notes where lead_id = any (ids)),
      'applications', (select count(*) from public.applications where lead_id = any (ids)),
      'admissions_unverified', (select count(*) from public.admissions where lead_id = any (ids)),
      'notifications', (select count(*) from public.notifications where lead_id = any (ids)),
      'duplicate_review', (select count(*) from public.duplicate_candidates where lead_id = any (ids) or matched_lead_id = any (ids)),
      'consent_records', (select count(*) from public.consent_records where lead_id = any (ids)),
      'whatsapp_conversations', (select count(*) from public.whatsapp_conversations where lead_id = any (ids)),
      'whatsapp_messages', (select count(*) from public.whatsapp_messages where lead_id = any (ids))),
    'preserved', 'Users, profiles, authentication, settings, cron jobs, integrations, campaigns, audit log and this import batch record are never touched.');
  return r;
end $$;

create or replace function public.crm_test_cleanup_execute(p_batch uuid, p_phrase text, p_expected integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); ids uuid[]; pre jsonb; matched uuid[]; n integer;
begin
  if p_phrase is distinct from 'DELETE TEST DATA' then raise exception 'Type DELETE TEST DATA exactly to confirm' using errcode = 'P0001'; end if;
  perform 1 from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Import not found' using errcode = 'P0001'; end if;
  select coalesce(array_agg(lead_id) filter (where eligible), '{}') into ids from public._test_cleanup_classify(p_batch);
  if cardinality(ids) = 0 then raise exception 'There are no matching test leads to delete' using errcode = 'P0001'; end if;
  if p_expected is distinct from cardinality(ids) then
    raise exception 'The records changed since the preview (% now match). Review the preview again.', cardinality(ids) using errcode = 'P0001';
  end if;
  pre := public.crm_test_cleanup_preview(p_batch) -> 'will_delete';
  -- genuine leads that were flagged for duplicate review only because of a test lead
  select coalesce(array_agg(distinct x), '{}') into matched from (
    select matched_lead_id x from public.duplicate_candidates where lead_id = any (ids) and not (matched_lead_id = any (ids))
    union select lead_id from public.duplicate_candidates where matched_lead_id = any (ids) and not (lead_id = any (ids))) q;
  perform set_config('app.maintenance', 'on', true);                   -- history tables are append-only except for maintenance RPCs
  delete from public.whatsapp_messages where lead_id = any (ids);
  delete from public.whatsapp_conversations where lead_id = any (ids);
  delete from public.leads where id = any (ids);                       -- every other dependent row cascades (enquiries, assignments, calls, follow-ups, history, notes, activities, applications, admissions, notifications, duplicates, consent)
  get diagnostics n = row_count;
  update public.leads l set needs_review = exists (select 1 from public.duplicate_candidates d where d.status = 'OPEN' and (d.lead_id = l.id or d.matched_lead_id = l.id))
   where l.id = any (matched);
  update public.import_batches set test_cleaned_at = now(), test_cleaned_by = actor, is_test = true, updated_at = now(),
         test_cleanup_summary = jsonb_build_object('leads_deleted', n, 'deleted', pre) where id = p_batch;
  perform public._audit(actor, 'TEST_DATA_CLEANED', 'import_batch', p_batch::text, jsonb_build_object('leads_deleted', n, 'deleted', pre));
  return jsonb_build_object('leads_deleted', n, 'deleted', pre);
end $$;

-- ───────────────────────── assignment audit (administrator diagnostic) ─────────────────────────
create or replace function public.crm_assignment_audit() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d0 timestamptz := public._ist_day_start();
begin
  perform public._require_admin();
  return jsonb_build_object(
    'totals', (select jsonb_build_object('leads', count(*), 'assigned', count(*) filter (where assigned_to is not null),
         'unassigned_open', count(*) filter (where assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
         'unassigned_closed', count(*) filter (where assigned_to is null and stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
         'test_leads', count(*) filter (where is_synthetic), 'production_leads', count(*) filter (where not is_synthetic)) from public.leads where deleted_at is null),
    'counsellors', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'full_name', p.full_name, 'is_active', p.is_active, 'is_available', p.is_available, 'daily_capacity', p.daily_capacity,
         'assigned_today', (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= d0),
         'remaining_today', greatest(p.daily_capacity - (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= d0), 0),
         'currently_owns', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null)) order by p.full_name)
         from public.user_profiles p where p.role = 'COUNSELLOR'), '[]'::jsonb),
    'assignments_by_method', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'count', n) order by method) from (select method, count(*) n from public.lead_assignments group by 1) t), '[]'::jsonb),
    'days_over_capacity', coalesce((select jsonb_agg(jsonb_build_object('day', t.day, 'counsellor', t.full_name, 'assigned', t.n, 'daily_capacity', t.daily_capacity, 'methods', t.m) order by t.day desc) from (
         select to_char(a.assigned_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day, p.full_name, p.daily_capacity, count(*) as n, array_agg(distinct a.method) as m
           from public.lead_assignments a join public.user_profiles p on p.id = a.assigned_to
          group by 1, 2, 3 having count(*) > p.daily_capacity order by 1 desc limit 30) t), '[]'::jsonb),
    'imports', coalesce((select jsonb_agg(jsonb_build_object('batch_code', b.batch_code, 'created_at', b.created_at, 'assignment_mode', b.assignment_mode, 'override_capacity', b.override_capacity,
         'is_test', b.is_test, 'new_leads', b.created_count, 'assigned', b.assigned_count, 'test_cleaned_at', b.test_cleaned_at) order by b.created_at desc)
         from (select * from public.import_batches order by created_at desc limit 20) b), '[]'::jsonb));
end $$;

revoke execute on function public._test_cleanup_classify(uuid), public.crm_set_batch_test_flag(uuid, boolean), public.crm_test_cleanup_preview(uuid),
  public.crm_test_cleanup_execute(uuid, text, integer), public.crm_assignment_audit() from public, anon, authenticated, service_role;
grant execute on function public.crm_set_batch_test_flag(uuid, boolean), public.crm_test_cleanup_preview(uuid),
  public.crm_test_cleanup_execute(uuid, text, integer), public.crm_assignment_audit() to authenticated;


-- ───────────────────────── deployment compatibility report (admin only, read-only, no personal data) ─────────────────────────
-- Reports which database objects the deployed application needs but are missing or mis-granted. Returns names only.
create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  req_fn text[][] := array[
    ['crm_dashboard_stats','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'],
    ['crm_chart_data','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'],
    ['crm_source_analytics','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'],
    ['crm_campaign_performance','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'],
    ['crm_team_performance','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text'],
    ['crm_dashboard_stats','p_from timestamp with time zone, p_to timestamp with time zone'],
    ['crm_chart_data','p_from timestamp with time zone, p_to timestamp with time zone'],
    ['crm_team_performance','p_from timestamp with time zone, p_to timestamp with time zone'],
    ['crm_assignment_audit',''],
    ['crm_test_cleanup_preview','p_batch uuid'],
    ['crm_test_cleanup_execute','p_batch uuid, p_phrase text, p_expected integer'],
    ['crm_set_batch_test_flag','p_batch uuid, p_is_test boolean'],
    ['crm_import_configure','p_batch uuid, p jsonb'],
    ['crm_import_process_chunk','p_batch uuid, p_limit integer'],
    ['crm_nav_counts',''], ['crm_schema_compat','']];
  req_col text[][] := array[['import_batches','is_test'],['import_batches','override_capacity'],['import_batches','test_cleaned_at'],
    ['import_batches','test_cleaned_by'],['import_batches','test_cleanup_summary'],['leads','is_synthetic'],['leads','import_batch_id']];
  missing jsonb := '[]'; i int; oid_ oid;
begin
  perform public._require_admin();
  for i in 1 .. array_length(req_fn, 1) loop
    select p.oid into oid_ from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = req_fn[i][1]
      and pg_get_function_identity_arguments(p.oid) = req_fn[i][2];
    if oid_ is null then
      missing := missing || jsonb_build_object('kind', 'function', 'name', req_fn[i][1], 'expected_arguments', req_fn[i][2], 'problem', 'missing or different argument names/types');
    else
      if not has_function_privilege('authenticated', oid_, 'execute') then missing := missing || jsonb_build_object('kind', 'permission', 'name', req_fn[i][1], 'problem', 'authenticated cannot execute'); end if;
      if has_function_privilege('anon', oid_, 'execute') then missing := missing || jsonb_build_object('kind', 'permission', 'name', req_fn[i][1], 'problem', 'anon can execute (must not)'); end if;
    end if;
  end loop;
  for i in 1 .. array_length(req_col, 1) loop
    if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = req_col[i][1] and column_name = req_col[i][2]) then
      missing := missing || jsonb_build_object('kind', 'column', 'name', req_col[i][1] || '.' || req_col[i][2], 'problem', 'missing');
    end if;
  end loop;
  if not exists (select 1 from pg_trigger where tgname = 'trg_block_test_outbound' and not tgisinternal) then
    missing := missing || jsonb_build_object('kind', 'trigger', 'name', 'trg_block_test_outbound', 'problem', 'missing');
  end if;
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', '0013_fix_scoped_dashboard_functions.sql', 'missing', missing, 'checked_at', now());
end $$;
revoke execute on function public.crm_schema_compat() from public, anon, authenticated, service_role;
grant execute on function public.crm_schema_compat() to authenticated;

notify pgrst, 'reload schema';
