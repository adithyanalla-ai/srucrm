-- Analytics. Functions marked SECURITY INVOKER run under the caller's RLS, so a counsellor automatically sees
-- figures for their own leads only while an administrator sees everything — one code path, no second copy of the rules.
-- Cohort semantics: leads CREATED inside [p_from, p_to). "Interested / Qualified / Applications / Confirmed" count leads that
-- have REACHED that milestone (monotonic timestamps), so a later "Not interested" does not erase the funnel history.
-- Snapshot metrics (unassigned, due today, overdue) always describe the present moment, not the selected range.

create or replace function public.crm_dashboard_stats(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security invoker set search_path = public as $$
  with day0 as (select public._ist_day_start() as s),
  c as (select * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to),
  fu as (select scheduled_at from public.follow_ups where status = 'PENDING')
  select jsonb_build_object(
    'total_unique', (select count(*) from c),
    'total_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to),
    'duplicate_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and e.was_duplicate),
    'new_today', (select count(*) from public.leads l, day0 where l.deleted_at is null and l.created_at >= day0.s),
    'assigned_today', (select count(*) from public.leads l, day0 where l.deleted_at is null and l.assigned_at >= day0.s),
    'unassigned', (select count(*) from public.leads where deleted_at is null and assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'assigned', (select count(*) from c where assigned_to is not null),
    'all_assigned', (select count(*) from public.leads where deleted_at is null and assigned_to is not null),
    'uncontacted', (select count(*) from public.leads where deleted_at is null and assigned_to is not null and stage = 'NEW_LEAD'),
    'contacted', (select count(*) from c where first_contacted_at is not null),
    'interested', (select count(*) from c where first_interested_at is not null),
    'qualified', (select count(*) from c where first_qualified_at is not null),
    'followups_today', (select count(*) from fu, day0 where scheduled_at >= greatest(day0.s, now()) and scheduled_at < day0.s + interval '1 day'),
    'overdue', (select count(*) from fu where scheduled_at < now()),
    'applications', (select count(*) from c where application_submitted_at is not null),
    'confirmed', (select count(*) from c where admission_confirmed_at is not null),
    'closed', (select count(*) from c where stage in ('NOT_INTERESTED','NOT_ELIGIBLE','INVALID_LEAD','CLOSED')),
    'current_interested', (select count(*) from public.leads where deleted_at is null and stage = 'INTERESTED'),
    'current_qualified', (select count(*) from public.leads where deleted_at is null and stage = 'QUALIFIED'),
    'all_applications', (select count(*) from public.leads where deleted_at is null and application_submitted_at is not null),
    'all_confirmed', (select count(*) from public.leads where deleted_at is null and admission_confirmed_at is not null),
    'needs_review', (select count(*) from public.leads where deleted_at is null and needs_review)
  )
$$;

create or replace function public.crm_chart_data(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security invoker set search_path = public as $$
  with c as (select * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to)
  select jsonb_build_object(
    'trend', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'leads', n) order by d) from (
        select to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as d, count(*) as n from c group by 1) t), '[]'::jsonb),
    'enquiry_trend', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'enquiries', n) order by d) from (
        select to_char(received_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as d, count(*) as n from public.lead_enquiries
         where received_at >= p_from and received_at < p_to group by 1) t), '[]'::jsonb),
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

-- Source comparison. Meta is split by platform where attribution reliably says so; otherwise "Meta (platform not reported)".
create or replace function public.crm_source_analytics(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security invoker set search_path = public as $$
  with enq as (
    select e.acquisition_source as src, lower(coalesce(e.platform, l.acquisition_platform)) as plat, e.was_duplicate, e.lead_id
      from public.lead_enquiries e join public.leads l on l.id = e.lead_id
     where e.received_at >= p_from and e.received_at < p_to and l.deleted_at is null),
  lds as (select acquisition_source as src, lower(acquisition_platform) as plat, * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to),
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

-- Campaign performance. Spend is reported only when VERIFIED advertising metrics exist; otherwise null (shown as "Not Available").
create or replace function public.crm_campaign_performance(p_from timestamptz, p_to timestamptz) returns jsonb
language sql stable security invoker set search_path = public as $$
  with c as (select coalesce(campaign_name, '(no campaign)') as campaign, * from public.leads where deleted_at is null and created_at >= p_from and created_at < p_to),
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

create or replace function public.crm_nav_counts() returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'unassigned', (select count(*) from public.leads where deleted_at is null and assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'new_leads', (select count(*) from public.leads where deleted_at is null and stage = 'NEW_LEAD'),
    'overdue', (select count(*) from public.follow_ups where status = 'PENDING' and scheduled_at < now()),
    'due_today', (select count(*) from public.follow_ups, (select public._ist_day_start() s) d where status = 'PENDING' and scheduled_at >= d.s and scheduled_at < d.s + interval '1 day'),
    'unread_messages', (select coalesce(sum(unread_count), 0) from public.whatsapp_conversations),
    'unread_notifications', (select count(*) from public.notifications where user_id = auth.uid() and not is_read),
    'duplicates', (select count(*) from public.leads where deleted_at is null and needs_review)
  )
$$;

-- ───────────────────────── admin-only team reporting ─────────────────────────
-- Current workload (ownership right now) per counsellor.
create or replace function public.crm_team_snapshot() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d0 timestamptz := public._ist_day_start();
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'is_active', p.is_active, 'is_available', p.is_available, 'daily_capacity', p.daily_capacity,
    'assigned_today', (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= d0),
    'total_assigned', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null),
    'uncontacted', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and l.stage = 'NEW_LEAD'),
    'followups_due', (select count(*) from public.follow_ups f where f.counsellor_id = p.id and f.status = 'PENDING' and f.scheduled_at >= d0 and f.scheduled_at < d0 + interval '1 day'),
    'overdue', (select count(*) from public.follow_ups f where f.counsellor_id = p.id and f.status = 'PENDING' and f.scheduled_at < now()),
    'interested', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and l.first_interested_at is not null),
    'qualified', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and l.first_qualified_at is not null),
    'applications', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and l.application_submitted_at is not null),
    'confirmed', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and l.admission_confirmed_at is not null)
  ) order by p.full_name) from public.user_profiles p where p.role = 'COUNSELLOR'), '[]'::jsonb);
end $$;

-- Activity-based performance in a date range. "Contribution" metrics follow the counsellor who did the work even if the lead
-- has since been reassigned; "current" metrics in crm_team_snapshot follow present ownership.
create or replace function public.crm_team_performance(p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(row_to_json(t)::jsonb order by t.full_name) from (
    select p.id, p.full_name, p.is_active,
      (select count(distinct a.lead_id) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= p_from and a.assigned_at < p_to) as leads_assigned,
      (select count(distinct c.lead_id) from public.call_logs c where c.counsellor_id = p.id and c.called_at >= p_from and c.called_at < p_to) as leads_attempted,
      (select count(distinct c.lead_id) from public.call_logs c where c.counsellor_id = p.id and c.outcome = 'CONNECTED' and c.called_at >= p_from and c.called_at < p_to) as leads_contacted,
      (select count(*) from public.call_logs c where c.counsellor_id = p.id and c.called_at >= p_from and c.called_at < p_to) as contact_attempts,
      (select count(*) from public.call_logs c where c.counsellor_id = p.id and c.outcome = 'CONNECTED' and c.called_at >= p_from and c.called_at < p_to) as successful_connections,
      (select round(avg(extract(epoch from (a.first_contact_at - a.assigned_at)))) from public.lead_assignments a
        where a.assigned_to = p.id and a.first_contact_at is not null and a.assigned_at >= p_from and a.assigned_at < p_to) as avg_first_response_seconds,
      (select count(*) from public.follow_ups f where f.completed_by = p.id and f.completed_at >= p_from and f.completed_at < p_to) as followups_completed,
      (select count(*) from public.follow_ups f where f.counsellor_id = p.id and f.status = 'PENDING' and f.scheduled_at < now()) as overdue_followups,
      (select count(distinct h.lead_id) from public.lead_status_history h where h.changed_by = p.id and h.new_stage = 'INTERESTED' and h.created_at >= p_from and h.created_at < p_to) as interested_students,
      (select count(distinct h.lead_id) from public.lead_status_history h where h.changed_by = p.id and h.new_stage = 'QUALIFIED' and h.created_at >= p_from and h.created_at < p_to) as qualified_students,
      (select count(distinct h.lead_id) from public.lead_status_history h where h.changed_by = p.id and h.new_stage = 'APPLICATION_SUBMITTED' and h.created_at >= p_from and h.created_at < p_to) as applications,
      (select count(*) from public.admissions ad where ad.credited_counsellor_id = p.id and ad.status = 'VERIFIED' and ad.verified_at >= p_from and ad.verified_at < p_to) as confirmed_admissions
    from public.user_profiles p where p.role = 'COUNSELLOR') t), '[]'::jsonb);
end $$;
