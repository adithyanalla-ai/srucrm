-- Transactional business logic. Every function:
--   * is SECURITY DEFINER with a pinned search_path,
--   * re-checks the caller's role / ownership itself (RLS is bypassed inside),
--   * writes the lead change, history, activity, notification and audit rows in ONE transaction.

-- ───────────────────────── internal helpers ─────────────────────────
create or replace function public._stage_rank(s public.lead_stage) returns int
language sql immutable as $$
  select case s
    when 'NEW_LEAD' then 0 when 'CONTACTED' then 1 when 'INTERESTED' then 2 when 'QUALIFIED' then 3
    when 'COUNSELLING_SCHEDULED' then 4 when 'COUNSELLING_COMPLETED' then 5 when 'APPLICATION_STARTED' then 6
    when 'APPLICATION_SUBMITTED' then 7 when 'ADMISSION_PROCESSING' then 8 when 'ADMISSION_CONFIRMED' then 9
    else -1 end
$$;

create or replace function public._is_closed(s public.lead_stage) returns boolean
language sql immutable as $$ select s in ('NOT_INTERESTED','NOT_ELIGIBLE','INVALID_LEAD','CLOSED') $$;

create or replace function public._log_activity(p_lead uuid, p_actor uuid, p_kind text, p_summary text, p_meta jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.lead_activities (lead_id, actor_id, kind, summary, metadata) values (p_lead, p_actor, p_kind, p_summary, coalesce(p_meta, '{}'));
$$;

create or replace function public._audit(p_actor uuid, p_action text, p_entity text, p_entity_id text, p_details jsonb default '{}')
returns void language sql security definer set search_path = public as $$
  insert into public.audit_logs (actor_id, action, entity, entity_id, details) values (p_actor, p_action, p_entity, p_entity_id, coalesce(p_details, '{}'));
$$;

create or replace function public._notify(p_user uuid, p_kind text, p_title text, p_body text, p_lead uuid, p_link text, p_dedupe text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_user is null then return; end if;
  insert into public.notifications (user_id, kind, title, body, lead_id, link, dedupe_key)
  values (p_user, p_kind, p_title, p_body, p_lead, p_link, p_dedupe)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing;
end $$;

create or replace function public._notify_admins(p_kind text, p_title text, p_body text, p_lead uuid, p_link text, p_dedupe text default null)
returns void language plpgsql security definer set search_path = public as $$
declare a record;
begin
  for a in select id from public.user_profiles where role = 'ADMIN' and is_active loop
    perform public._notify(a.id, p_kind, p_title, p_body, p_lead, p_link,
                           case when p_dedupe is null then null else p_dedupe || ':' || a.id::text end);
  end loop;
end $$;

create or replace function public._ist_day_start(p_ts timestamptz default now()) returns timestamptz
language sql stable as $$ select date_trunc('day', p_ts at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' $$;

create or replace function public._refresh_next_follow_up(p_lead uuid) returns void
language sql security definer set search_path = public as $$
  update public.leads l
     set next_follow_up_at = (select min(scheduled_at) from public.follow_ups f where f.lead_id = p_lead and f.status = 'PENDING')
   where l.id = p_lead;
$$;

create or replace function public._require_admin() returns uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Administrator permission required' using errcode = '42501'; end if;
  return auth.uid();
end $$;

create or replace function public._require_active() returns uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_active_user() then raise exception 'Not authenticated or account inactive' using errcode = '42501'; end if;
  return auth.uid();
end $$;

-- ───────────────────────── assignment ─────────────────────────
create or replace function public._assign_one(p_lead uuid, p_counsellor uuid, p_actor uuid, p_method text, p_reason text)
returns boolean language plpgsql security definer set search_path = public as $$
declare l public.leads%rowtype; c public.user_profiles%rowtype; prev uuid; prev_name text; actor_name text;
begin
  select * into l from public.leads where id = p_lead and deleted_at is null for update;
  if not found then return false; end if;
  select * into c from public.user_profiles where id = p_counsellor;
  if not found or c.role <> 'COUNSELLOR' or not c.is_active or not c.is_available then
    raise exception 'Counsellor % is not active and available', coalesce(c.full_name, p_counsellor::text) using errcode = 'P0001';
  end if;
  if l.assigned_to = p_counsellor then return false; end if;

  prev := l.assigned_to;
  update public.lead_assignments set unassigned_at = now() where lead_id = p_lead and unassigned_at is null;
  insert into public.lead_assignments (lead_id, assigned_to, assigned_by, method, reason) values (p_lead, p_counsellor, p_actor, p_method, p_reason);
  update public.leads set assigned_to = p_counsellor, assigned_at = now(), assigned_by = p_actor, version = version + 1 where id = p_lead;
  -- Pending follow-ups follow the lead to its new owner; completed ones stay as history.
  update public.follow_ups set counsellor_id = p_counsellor where lead_id = p_lead and status = 'PENDING';

  select full_name into actor_name from public.user_profiles where id = p_actor;
  if prev is null then
    perform public._log_activity(p_lead, p_actor, 'ASSIGNED',
      coalesce(actor_name, 'Automatic rule') || ' assigned lead to ' || c.full_name, jsonb_build_object('to', p_counsellor, 'method', p_method));
    perform public._notify(p_counsellor, 'LEAD_ASSIGNED', 'New lead assigned', l.full_name || ' (' || l.lead_code || ')', p_lead, '/counsellor/leads/' || p_lead);
  else
    select full_name into prev_name from public.user_profiles where id = prev;
    perform public._log_activity(p_lead, p_actor, 'REASSIGNED',
      coalesce(actor_name, 'Automatic rule') || ' reassigned lead from ' || coalesce(prev_name, 'previous counsellor') || ' to ' || c.full_name,
      jsonb_build_object('from', prev, 'to', p_counsellor, 'reason', p_reason));
    perform public._notify(p_counsellor, 'LEAD_REASSIGNED', 'Lead reassigned to you', l.full_name || ' (' || l.lead_code || ')', p_lead, '/counsellor/leads/' || p_lead);
    perform public._notify(prev, 'LEAD_REASSIGNED', 'Lead reassigned away from you', l.full_name || ' (' || l.lead_code || ')', null, '/counsellor/leads');
  end if;
  perform public._refresh_next_follow_up(p_lead);
  return true;
end $$;

create or replace function public.crm_assign_leads(p_lead_ids uuid[], p_counsellor uuid, p_reason text default null)
returns integer language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); n int := 0; id uuid; method text;
begin
  if p_lead_ids is null or cardinality(p_lead_ids) = 0 then return 0; end if;
  if cardinality(p_lead_ids) > 2000 then raise exception 'Too many leads in one request (max 2000)'; end if;
  method := case when cardinality(p_lead_ids) > 1 then 'BULK' else 'MANUAL' end;
  -- Deterministic lock order prevents deadlocks between concurrent bulk assignments.
  for id in select x from unnest(p_lead_ids) x order by x loop
    if public._assign_one(id, p_counsellor, actor, method, p_reason) then n := n + 1; end if;
  end loop;
  perform public._audit(actor, 'LEADS_ASSIGNED', 'lead', null, jsonb_build_object('count', n, 'counsellor', p_counsellor, 'reason', p_reason));
  return n;
end $$;

create or replace function public.crm_distribute_leads(p_lead_ids uuid[], p_counsellors uuid[])
returns integer language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); n int := 0; i int := 0; k int; id uuid;
begin
  k := coalesce(cardinality(p_counsellors), 0);
  if k = 0 then raise exception 'Select at least one counsellor'; end if;
  if cardinality(p_lead_ids) > 2000 then raise exception 'Too many leads in one request (max 2000)'; end if;
  for id in select x from unnest(p_lead_ids) x order by x loop
    if public._assign_one(id, p_counsellors[(i % k) + 1], actor, 'BULK', 'Distributed evenly') then n := n + 1; end if;
    i := i + 1;
  end loop;
  perform public._audit(actor, 'LEADS_DISTRIBUTED', 'lead', null, jsonb_build_object('count', n, 'counsellors', p_counsellors));
  return n;
end $$;

-- Optional round-robin. Returns the counsellor chosen, or null when disabled / nobody has capacity.
create or replace function public._auto_assign(p_lead uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare cfg jsonb; ids uuid[]; idx int; pick uuid; start_ts timestamptz := public._ist_day_start(); tries int := 0; n int;
begin
  select value into cfg from public.app_settings where key = 'auto_assignment' for update;
  if cfg is null or coalesce((cfg ->> 'enabled')::boolean, false) = false then return null; end if;

  select array_agg(p.id order by p.full_name, p.id) into ids
    from public.user_profiles p
   where p.role = 'COUNSELLOR' and p.is_active and p.is_available
     and (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= start_ts) < p.daily_capacity;
  n := coalesce(cardinality(ids), 0);
  if n = 0 then return null; end if;

  idx := coalesce((cfg ->> 'last_index')::int, -1);
  idx := (idx + 1) % n;
  pick := ids[idx + 1];
  perform public._assign_one(p_lead, pick, null, 'ROUND_ROBIN', 'Automatic round-robin');
  update public.app_settings set value = jsonb_set(value, '{last_index}', to_jsonb(idx)), updated_at = now() where key = 'auto_assignment';
  return pick;
end $$;

-- ───────────────────────── the counsellor workflow: one atomic update ─────────────────────────
create or replace function public.crm_update_lead(
  p_lead_id uuid,
  p_expected_version integer default null,
  p_stage public.lead_stage default null,
  p_call_outcome public.call_outcome default null,
  p_call_duration integer default null,
  p_note text default null,
  p_priority public.lead_priority default null,
  p_closure_reason text default null,
  p_follow_up_at timestamptz default null,
  p_follow_up_type public.follow_up_type default 'PHONE_CALL',
  p_follow_up_notes text default null,
  p_follow_up_priority public.lead_priority default null,
  p_complete_follow_up_id uuid default null,
  p_fields jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public._require_active();
  admin boolean := public.is_admin();
  l public.leads%rowtype;
  new_stage public.lead_stage;
  stage_changed boolean := false;
  r int;
  fu_id uuid;
  reason text := nullif(trim(coalesce(p_closure_reason, '')), '');
  note text := nullif(trim(coalesce(p_note, '')), '');
  actor_name text;
  f jsonb := coalesce(p_fields, '{}'::jsonb);
begin
  select * into l from public.leads where id = p_lead_id and deleted_at is null for update;
  if not found or (not admin and l.assigned_to is distinct from actor) then
    raise exception 'Lead not found or access denied' using errcode = '42501';
  end if;
  if p_expected_version is not null and l.version <> p_expected_version then
    raise exception 'version_conflict: this lead was changed by someone else (current version %)', l.version using errcode = '40001';
  end if;

  fu_id := case when p_follow_up_at is not null then gen_random_uuid() end;   -- known up-front so history can reference it without UPDATEing append-only rows
  select full_name into actor_name from public.user_profiles where id = actor;
  new_stage := coalesce(p_stage, l.stage);

  if p_stage = 'ADMISSION_CONFIRMED' then
    raise exception 'Admission can only be confirmed through administrator verification' using errcode = 'P0001';
  end if;
  -- Counsellors may add notes to a closed/confirmed lead but not change its stage or log new outcomes.
  if not admin and (public._is_closed(l.stage) or l.stage = 'ADMISSION_CONFIRMED')
     and (p_stage is not null or p_call_outcome is not null or p_follow_up_at is not null) then
    raise exception 'This lead is closed. An administrator must reopen it first.' using errcode = 'P0001';
  end if;
  if admin and l.stage = 'ADMISSION_CONFIRMED' and p_stage is not null and p_stage <> l.stage then
    raise exception 'Confirmed admissions cannot be moved. Revoke verification first.' using errcode = 'P0001';
  end if;

  -- Automatic stage rule: a connected call on a brand-new lead means "contacted".
  -- Unanswered / busy / switched-off outcomes NEVER move a lead backwards or forwards by themselves.
  if p_stage is null and p_call_outcome = 'CONNECTED' and l.stage = 'NEW_LEAD' then
    new_stage := 'CONTACTED';
  end if;
  stage_changed := new_stage <> l.stage;

  if stage_changed and public._is_closed(new_stage) and reason is null then
    raise exception 'A closure reason is required for % leads', replace(lower(new_stage::text), '_', ' ') using errcode = 'P0001';
  end if;
  if p_call_outcome = 'CALLBACK_REQUESTED' and p_follow_up_at is null then
    raise exception 'A follow-up date is required when a callback is requested' using errcode = 'P0001';
  end if;
  if p_follow_up_at is not null and p_follow_up_at < now() - interval '5 minutes' then
    raise exception 'Follow-up time must be in the future' using errcode = 'P0001';
  end if;

  -- Complete missing profile information (whitelist; mobile only when currently blank unless admin).
  update public.leads set
    full_name = coalesce(nullif(trim(f ->> 'full_name'), ''), full_name),
    alternate_mobile = coalesce(nullif(trim(f ->> 'alternate_mobile'), ''), alternate_mobile),
    email = coalesce(nullif(trim(f ->> 'email'), ''), email),
    state = coalesce(nullif(trim(f ->> 'state'), ''), state),
    district = coalesce(nullif(trim(f ->> 'district'), ''), district),
    qualification = coalesce(nullif(trim(f ->> 'qualification'), ''), qualification),
    stream = coalesce(nullif(trim(f ->> 'stream'), ''), stream),
    programme = coalesce(nullif(trim(f ->> 'programme'), ''), programme),
    preferred_language = coalesce(nullif(trim(f ->> 'preferred_language'), ''), preferred_language),
    mobile = case when (mobile is null or admin) and nullif(trim(f ->> 'mobile'), '') is not null then trim(f ->> 'mobile') else mobile end
  where id = p_lead_id;

  -- Call attempt
  if p_call_outcome is not null then
    insert into public.call_logs (lead_id, counsellor_id, outcome, duration_seconds, notes) values (p_lead_id, actor, p_call_outcome, p_call_duration, note);
    update public.leads set
      contact_attempts = contact_attempts + 1,
      latest_call_outcome = p_call_outcome,
      last_contacted_at = case when p_call_outcome = 'CONNECTED' then now() else last_contacted_at end,
      first_contacted_at = case when p_call_outcome = 'CONNECTED' then coalesce(first_contacted_at, now()) else first_contacted_at end
    where id = p_lead_id;
    update public.lead_assignments set first_contact_at = now()
     where lead_id = p_lead_id and unassigned_at is null and first_contact_at is null;
    perform public._log_activity(p_lead_id, actor, 'CALL_LOGGED',
      actor_name || ' logged a call: ' || replace(initcap(replace(lower(p_call_outcome::text), '_', ' ')), '_', ' '),
      jsonb_build_object('outcome', p_call_outcome, 'duration', p_call_duration));
  end if;

  -- Stage change
  if stage_changed then
    r := public._stage_rank(new_stage);
    update public.leads set
      stage = new_stage,
      closure_reason = case when public._is_closed(new_stage) then reason else null end,
      closed_at = case when public._is_closed(new_stage) then now() else null end,
      first_contacted_at = case when r >= 1 then coalesce(first_contacted_at, now()) else first_contacted_at end,
      first_interested_at = case when r >= 2 then coalesce(first_interested_at, now()) else first_interested_at end,
      first_qualified_at = case when r >= 3 then coalesce(first_qualified_at, now()) else first_qualified_at end,
      application_submitted_at = case when r >= 7 then coalesce(application_submitted_at, now()) else application_submitted_at end,
      application_status = case when new_stage = 'APPLICATION_SUBMITTED' then 'SUBMITTED'
                                when new_stage = 'APPLICATION_STARTED' and application_status = 'NOT_STARTED' then 'STARTED'
                                else application_status end,
      admission_status = case when new_stage = 'ADMISSION_PROCESSING' then 'PROCESSING' else admission_status end
    where id = p_lead_id;
    insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note, reason, follow_up_id)
      values (p_lead_id, l.stage, new_stage, actor, note, reason, fu_id);
    perform public._log_activity(p_lead_id, actor, 'STATUS_CHANGED',
      actor_name || ' updated status to ' || initcap(replace(lower(new_stage::text), '_', ' ')),
      jsonb_build_object('from', l.stage, 'to', new_stage, 'reason', reason));
    if new_stage in ('APPLICATION_STARTED','APPLICATION_SUBMITTED') then
      insert into public.applications (lead_id, started_at, submitted_at, programme, updated_by)
        values (p_lead_id, now(), case when new_stage = 'APPLICATION_SUBMITTED' then now() end, l.programme, actor)
      on conflict (lead_id) do update set
        started_at = coalesce(public.applications.started_at, now()),
        submitted_at = case when new_stage = 'APPLICATION_SUBMITTED' then coalesce(public.applications.submitted_at, now()) else public.applications.submitted_at end,
        updated_by = actor;
    end if;
    if new_stage = 'APPLICATION_SUBMITTED' then
      perform public._notify_admins('APPLICATION_SUBMITTED', 'Application submitted', l.full_name || ' (' || l.lead_code || ')', p_lead_id, '/admin/leads/' || p_lead_id);
    end if;
  end if;

  -- Note
  if note is not null then
    insert into public.lead_notes (lead_id, author_id, body) values (p_lead_id, actor, note);
    update public.leads set notes = left(note, 500) where id = p_lead_id;
    perform public._log_activity(p_lead_id, actor, 'NOTE_ADDED', actor_name || ' added a note', '{}');
  end if;

  if p_priority is not null and p_priority <> l.priority then
    update public.leads set priority = p_priority where id = p_lead_id;
    perform public._log_activity(p_lead_id, actor, 'PRIORITY_CHANGED', actor_name || ' set priority to ' || lower(p_priority::text), '{}');
  end if;

  -- Completing an existing follow-up is always explicit.
  if p_complete_follow_up_id is not null then
    update public.follow_ups set status = 'COMPLETED', completed_at = now(), completed_by = actor
     where id = p_complete_follow_up_id and lead_id = p_lead_id and status = 'PENDING';
    perform public._log_activity(p_lead_id, actor, 'FOLLOW_UP_COMPLETED', actor_name || ' completed a follow-up', jsonb_build_object('follow_up_id', p_complete_follow_up_id));
  end if;

  -- Schedule a new follow-up
  if p_follow_up_at is not null then
    insert into public.follow_ups (id, lead_id, counsellor_id, type, scheduled_at, priority, notes, created_by)
      values (fu_id, p_lead_id, coalesce(l.assigned_to, actor), coalesce(p_follow_up_type, 'PHONE_CALL'), p_follow_up_at,
              coalesce(p_follow_up_priority, p_priority, l.priority), nullif(trim(coalesce(p_follow_up_notes, '')), ''), actor);
    perform public._log_activity(p_lead_id, actor, 'FOLLOW_UP_SCHEDULED',
      actor_name || ' scheduled a ' || lower(replace(coalesce(p_follow_up_type, 'PHONE_CALL')::text, '_', ' ')) || ' for ' ||
        to_char(p_follow_up_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM'),
      jsonb_build_object('follow_up_id', fu_id, 'at', p_follow_up_at));
  end if;

  perform public._refresh_next_follow_up(p_lead_id);
  update public.leads set version = version + 1 where id = p_lead_id returning * into l;

  return jsonb_build_object('lead_id', l.id, 'version', l.version, 'stage', l.stage,
                            'next_follow_up_at', l.next_follow_up_at, 'follow_up_id', fu_id);
end $$;

-- ───────────────────────── follow-ups ─────────────────────────
create or replace function public.crm_complete_follow_up(p_id uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); f public.follow_ups%rowtype; n text := nullif(trim(coalesce(p_note, '')), ''); nm text;
begin
  select * into f from public.follow_ups where id = p_id for update;
  if not found or not public.can_access_lead(f.lead_id) then raise exception 'Follow-up not found or access denied' using errcode = '42501'; end if;
  if f.status <> 'PENDING' then return; end if;
  update public.follow_ups set status = 'COMPLETED', completed_at = now(), completed_by = actor, notes = coalesce(n, notes) where id = p_id;
  select full_name into nm from public.user_profiles where id = actor;
  perform public._log_activity(f.lead_id, actor, 'FOLLOW_UP_COMPLETED', nm || ' completed a follow-up', jsonb_build_object('follow_up_id', p_id));
  perform public._refresh_next_follow_up(f.lead_id);
  update public.leads set version = version + 1 where id = f.lead_id;
end $$;

create or replace function public.crm_reschedule_follow_up(p_id uuid, p_new_at timestamptz, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); f public.follow_ups%rowtype; nm text;
begin
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'A reason is required to reschedule' using errcode = 'P0001'; end if;
  if p_new_at < now() - interval '5 minutes' then raise exception 'Follow-up time must be in the future' using errcode = 'P0001'; end if;
  select * into f from public.follow_ups where id = p_id for update;
  if not found or not public.can_access_lead(f.lead_id) then raise exception 'Follow-up not found or access denied' using errcode = '42501'; end if;
  if f.status <> 'PENDING' then raise exception 'Only pending follow-ups can be rescheduled' using errcode = 'P0001'; end if;
  update public.follow_ups set scheduled_at = p_new_at, reschedule_count = reschedule_count + 1, last_reschedule_reason = trim(p_reason),
         reminder_sent_at = null, overdue_notified_at = null where id = p_id;
  select full_name into nm from public.user_profiles where id = actor;
  perform public._log_activity(f.lead_id, actor, 'FOLLOW_UP_RESCHEDULED',
    nm || ' rescheduled a follow-up to ' || to_char(p_new_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') || ' — ' || trim(p_reason),
    jsonb_build_object('follow_up_id', p_id, 'from', f.scheduled_at, 'to', p_new_at));
  perform public._refresh_next_follow_up(f.lead_id);
  update public.leads set version = version + 1 where id = f.lead_id;
end $$;

create or replace function public.crm_cancel_follow_up(p_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); f public.follow_ups%rowtype; nm text;
begin
  select * into f from public.follow_ups where id = p_id for update;
  if not found or not public.can_access_lead(f.lead_id) then raise exception 'Follow-up not found or access denied' using errcode = '42501'; end if;
  if f.status <> 'PENDING' then return; end if;
  update public.follow_ups set status = 'CANCELLED' where id = p_id;
  select full_name into nm from public.user_profiles where id = actor;
  perform public._log_activity(f.lead_id, actor, 'FOLLOW_UP_CANCELLED', nm || ' cancelled a follow-up' || coalesce(' — ' || p_reason, ''), jsonb_build_object('follow_up_id', p_id));
  perform public._refresh_next_follow_up(f.lead_id);
  update public.leads set version = version + 1 where id = f.lead_id;
end $$;

-- ───────────────────────── application tracking & admission verification ─────────────────────────
create or replace function public.crm_update_application(p_lead uuid, p_fields jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public._require_active(); admin boolean := public.is_admin(); l public.leads%rowtype; a public.applications%rowtype;
  f jsonb := coalesce(p_fields, '{}'); nm text; doc public.verification_status; el public.verification_status; fee public.verification_status; ref text;
begin
  select * into l from public.leads where id = p_lead and deleted_at is null for update;
  if not found or (not admin and l.assigned_to is distinct from actor) then raise exception 'Lead not found or access denied' using errcode = '42501'; end if;
  if l.stage = 'ADMISSION_CONFIRMED' and not admin then raise exception 'Admission already confirmed' using errcode = 'P0001'; end if;
  insert into public.applications (lead_id, programme) values (p_lead, l.programme) on conflict (lead_id) do nothing;
  select * into a from public.applications where lead_id = p_lead for update;

  doc := coalesce((f ->> 'document_status')::public.verification_status, a.document_status);
  el := coalesce((f ->> 'eligibility_status')::public.verification_status, a.eligibility_status);
  fee := coalesce((f ->> 'fee_status')::public.verification_status, a.fee_status);
  -- Only administrators may mark documents / eligibility / fee as VERIFIED or REJECTED.
  if not admin and (
       (doc in ('VERIFIED','REJECTED') and doc is distinct from a.document_status) or
       (el in ('VERIFIED','REJECTED') and el is distinct from a.eligibility_status) or
       (fee in ('VERIFIED','REJECTED') and fee is distinct from a.fee_status)) then
    raise exception 'Only an administrator can verify or reject documents, eligibility or fee' using errcode = '42501';
  end if;
  ref := coalesce(nullif(trim(f ->> 'reference_number'), ''), a.reference_number);

  update public.applications set
    programme = coalesce(nullif(trim(f ->> 'programme'), ''), programme),
    reference_number = ref, document_status = doc, eligibility_status = el, fee_status = fee,
    started_at = case when coalesce((f ->> 'started')::boolean, false) then coalesce(started_at, now()) else started_at end,
    submitted_at = case when coalesce((f ->> 'submitted')::boolean, false) then coalesce(submitted_at, now()) else submitted_at end,
    updated_by = actor
  where lead_id = p_lead;

  select full_name into nm from public.user_profiles where id = actor;
  perform public._log_activity(p_lead, actor, 'APPLICATION_UPDATED', nm || ' updated application progress', f);

  -- Keep the lead stage in step with application progress (never regress, never touch closed leads).
  if coalesce((f ->> 'submitted')::boolean, false) and not public._is_closed(l.stage) and public._stage_rank(l.stage) < 7 then
    insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note) values (p_lead, l.stage, 'APPLICATION_SUBMITTED', actor, 'Application submitted');
    update public.leads set stage = 'APPLICATION_SUBMITTED', application_status = 'SUBMITTED', application_submitted_at = coalesce(application_submitted_at, now()),
      first_contacted_at = coalesce(first_contacted_at, now()), first_interested_at = coalesce(first_interested_at, now()), first_qualified_at = coalesce(first_qualified_at, now())
     where id = p_lead;
    perform public._notify_admins('APPLICATION_SUBMITTED', 'Application submitted', l.full_name || ' (' || l.lead_code || ')', p_lead, '/admin/leads/' || p_lead);
  elsif coalesce((f ->> 'started')::boolean, false) and not public._is_closed(l.stage) and public._stage_rank(l.stage) < 6 then
    insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note) values (p_lead, l.stage, 'APPLICATION_STARTED', actor, 'Application started');
    update public.leads set stage = 'APPLICATION_STARTED', application_status = 'STARTED',
      first_contacted_at = coalesce(first_contacted_at, now()), first_interested_at = coalesce(first_interested_at, now()), first_qualified_at = coalesce(first_qualified_at, now())
     where id = p_lead;
  end if;
  update public.leads set version = version + 1 where id = p_lead;
end $$;

create or replace function public.crm_verify_admission(p_lead uuid, p_notes text default null, p_override boolean default false)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); l public.leads%rowtype; a public.applications%rowtype; nm text;
begin
  select * into l from public.leads where id = p_lead and deleted_at is null for update;
  if not found then raise exception 'Lead not found' using errcode = 'P0001'; end if;
  if l.stage = 'ADMISSION_CONFIRMED' then return; end if;
  if public._is_closed(l.stage) then raise exception 'Reopen this lead before verifying admission' using errcode = 'P0001'; end if;
  select * into a from public.applications where lead_id = p_lead;
  if not found or a.submitted_at is null then raise exception 'The application must be submitted before admission can be verified' using errcode = 'P0001'; end if;
  if not p_override and (a.document_status <> 'VERIFIED' or a.eligibility_status <> 'VERIFIED' or a.fee_status <> 'VERIFIED') then
    raise exception 'Documents, eligibility and admission fee must all be verified (or use override)' using errcode = 'P0001';
  end if;

  insert into public.admissions (lead_id, status, credited_counsellor_id, verified_by, verified_at, notes)
    values (p_lead, 'VERIFIED', l.assigned_to, actor, now(), p_notes)
  on conflict (lead_id) do update set status = 'VERIFIED', credited_counsellor_id = excluded.credited_counsellor_id,
    verified_by = actor, verified_at = now(), notes = excluded.notes;
  insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note) values (p_lead, l.stage, 'ADMISSION_CONFIRMED', actor, coalesce(p_notes, 'Admission verified'));
  update public.leads set stage = 'ADMISSION_CONFIRMED', admission_status = 'CONFIRMED', admission_confirmed_at = now(),
    first_contacted_at = coalesce(first_contacted_at, now()), first_interested_at = coalesce(first_interested_at, now()),
    first_qualified_at = coalesce(first_qualified_at, now()), application_submitted_at = coalesce(application_submitted_at, a.submitted_at),
    closure_reason = null, closed_at = null, version = version + 1
   where id = p_lead;
  select full_name into nm from public.user_profiles where id = actor;
  perform public._log_activity(p_lead, actor, 'ADMISSION_VERIFIED', nm || ' verified the admission', jsonb_build_object('override', p_override));
  perform public._notify(l.assigned_to, 'ADMISSION_VERIFIED', 'Admission verified', l.full_name || ' (' || l.lead_code || ')', p_lead, '/counsellor/leads/' || p_lead);
  perform public._audit(actor, 'ADMISSION_VERIFIED', 'lead', p_lead::text, jsonb_build_object('override', p_override, 'credited', l.assigned_to));
end $$;

create or replace function public.crm_reopen_lead(p_lead uuid, p_stage public.lead_stage default 'NEW_LEAD', p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); l public.leads%rowtype; nm text;
begin
  select * into l from public.leads where id = p_lead and deleted_at is null for update;
  if not found then raise exception 'Lead not found' using errcode = 'P0001'; end if;
  if not public._is_closed(l.stage) then raise exception 'Only closed leads can be reopened' using errcode = 'P0001'; end if;
  if public._is_closed(p_stage) or p_stage = 'ADMISSION_CONFIRMED' then raise exception 'Choose an open stage to reopen into' using errcode = 'P0001'; end if;
  insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note, reason) values (p_lead, l.stage, p_stage, actor, p_reason, 'Reopened');
  update public.leads set stage = p_stage, closure_reason = null, closed_at = null, version = version + 1 where id = p_lead;
  select full_name into nm from public.user_profiles where id = actor;
  perform public._log_activity(p_lead, actor, 'REOPENED', nm || ' reopened the lead' || coalesce(' — ' || p_reason, ''), '{}');
  perform public._audit(actor, 'LEAD_REOPENED', 'lead', p_lead::text, jsonb_build_object('stage', p_stage, 'reason', p_reason));
end $$;

-- ───────────────────────── notifications, profiles, views, settings ─────────────────────────
create or replace function public.crm_mark_notifications_read(p_ids uuid[] default null)
returns integer language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); n int;
begin
  update public.notifications set is_read = true, read_at = now()
   where user_id = actor and not is_read and (p_ids is null or id = any (p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.crm_update_my_profile(p_full_name text, p_phone text default null)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active();
begin
  update public.user_profiles set full_name = coalesce(nullif(trim(p_full_name), ''), full_name), phone = nullif(trim(coalesce(p_phone, '')), '') where id = actor;
end $$;

create or replace function public.crm_update_counsellor(p_id uuid, p_full_name text default null, p_phone text default null,
  p_is_active boolean default null, p_is_available boolean default null, p_daily_capacity integer default null)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); t public.user_profiles%rowtype;
begin
  select * into t from public.user_profiles where id = p_id for update;
  if not found then raise exception 'User not found' using errcode = 'P0001'; end if;
  if t.role = 'ADMIN' and p_is_active = false and (select count(*) from public.user_profiles where role = 'ADMIN' and is_active) <= 1 then
    raise exception 'Cannot deactivate the last active administrator' using errcode = 'P0001';
  end if;
  update public.user_profiles set
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    phone = case when p_phone is null then phone else nullif(trim(p_phone), '') end,
    is_active = coalesce(p_is_active, is_active),
    is_available = coalesce(p_is_available, is_available),
    daily_capacity = coalesce(p_daily_capacity, daily_capacity)
  where id = p_id;
  perform public._audit(actor, 'USER_UPDATED', 'user', p_id::text,
    jsonb_build_object('is_active', p_is_active, 'is_available', p_is_available, 'daily_capacity', p_daily_capacity));
end $$;

create or replace function public.crm_save_view(p_name text, p_filters jsonb, p_shared boolean default true)
returns uuid language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); v uuid;
begin
  insert into public.saved_views (owner_id, name, filters, is_shared) values (actor, left(trim(p_name), 60), coalesce(p_filters, '{}'), p_shared) returning id into v;
  return v;
end $$;

create or replace function public.crm_delete_view(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin();
begin delete from public.saved_views where id = p_id; end $$;

create or replace function public.crm_set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin();
begin
  if p_key not in ('auto_assignment','retention','admission_year') then raise exception 'Unknown setting' using errcode = 'P0001'; end if;
  insert into public.app_settings (key, value, updated_by) values (p_key, p_value, actor)
  on conflict (key) do update set value = case when p_key = 'auto_assignment'
      then jsonb_set(excluded.value, '{last_index}', coalesce(public.app_settings.value -> 'last_index', '-1'::jsonb)) else excluded.value end,
    updated_by = actor, updated_at = now();
  perform public._audit(actor, 'SETTING_CHANGED', 'setting', p_key, p_value);
end $$;

-- ───────────────────────── duplicates, merge, erasure ─────────────────────────
create or replace function public.crm_resolve_duplicate(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); d public.duplicate_candidates%rowtype; keep uuid; drop_id uuid; k public.leads%rowtype; x public.leads%rowtype;
begin
  select * into d from public.duplicate_candidates where id = p_id for update;
  if not found or d.status <> 'OPEN' then raise exception 'Duplicate review item not found or already resolved' using errcode = 'P0001'; end if;
  if p_action = 'DISMISS' then
    update public.duplicate_candidates set status = 'DISMISSED', reviewed_by = actor, reviewed_at = now() where id = p_id;
    update public.leads set needs_review = false where id in (d.lead_id, d.matched_lead_id)
      and not exists (select 1 from public.duplicate_candidates o where o.status = 'OPEN' and o.id <> p_id and (o.lead_id = leads.id or o.matched_lead_id = leads.id));
    perform public._audit(actor, 'DUPLICATE_DISMISSED', 'lead', d.lead_id::text, jsonb_build_object('matched', d.matched_lead_id));
    return;
  elsif p_action <> 'MERGE' then
    raise exception 'Unknown action' using errcode = 'P0001';
  end if;

  -- Keep the OLDER record (original acquisition source and history), fold the newer one into it.
  select * into k from public.leads where id = d.matched_lead_id for update;
  select * into x from public.leads where id = d.lead_id for update;
  if k.created_at <= x.created_at then keep := k.id; drop_id := x.id; else keep := x.id; drop_id := k.id; end if;

  perform set_config('app.maintenance', 'on', true);
  update public.lead_enquiries set lead_id = keep where lead_id = drop_id;
  update public.lead_notes set lead_id = keep where lead_id = drop_id;
  update public.lead_activities set lead_id = keep where lead_id = drop_id;
  update public.lead_status_history set lead_id = keep where lead_id = drop_id;
  update public.call_logs set lead_id = keep where lead_id = drop_id;
  update public.follow_ups set lead_id = keep where lead_id = drop_id;
  update public.lead_assignments set lead_id = keep where lead_id = drop_id;
  update public.whatsapp_conversations set lead_id = keep where lead_id = drop_id;
  update public.whatsapp_messages set lead_id = keep where lead_id = drop_id;
  update public.consent_records set lead_id = keep where lead_id = drop_id;
  delete from public.applications where lead_id = drop_id and exists (select 1 from public.applications where lead_id = keep);
  update public.applications set lead_id = keep where lead_id = drop_id;
  delete from public.admissions where lead_id = drop_id and exists (select 1 from public.admissions where lead_id = keep);
  update public.admissions set lead_id = keep where lead_id = drop_id;
  update public.duplicate_candidates set status = 'MERGED', reviewed_by = actor, reviewed_at = now() where id = p_id;
  delete from public.duplicate_candidates where status = 'OPEN' and (lead_id = drop_id or matched_lead_id = drop_id);

  select * into x from public.leads where id = drop_id;
  update public.leads set
    total_enquiries = total_enquiries + x.total_enquiries,
    email = coalesce(email, x.email),
    alternate_mobile = coalesce(alternate_mobile, case when x.mobile is distinct from mobile then x.mobile end),
    needs_review = false, version = version + 1
  where id = keep;
  perform public._refresh_next_follow_up(keep);
  update public.leads set deleted_at = now(), needs_review = false, next_follow_up_at = null, notes = 'Merged into ' || (select lead_code from public.leads where id = keep) where id = drop_id;
  perform public._log_activity(keep, actor, 'LEAD_MERGED', 'Duplicate record merged into this lead after review', jsonb_build_object('merged', drop_id));
  perform public._audit(actor, 'DUPLICATE_MERGED', 'lead', keep::text, jsonb_build_object('merged', drop_id));
end $$;

create or replace function public.crm_erase_lead(p_lead uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin();
begin
  if nullif(trim(coalesce(p_reason, '')), '') is null then raise exception 'A reason is required' using errcode = 'P0001'; end if;
  perform set_config('app.maintenance', 'on', true);
  update public.leads set full_name = 'Erased student', mobile = null, alternate_mobile = null, email = null, state = null, district = null,
    notes = null, closure_reason = null, deleted_at = now(), assigned_to = null, next_follow_up_at = null, version = version + 1 where id = p_lead;
  delete from public.lead_notes where lead_id = p_lead;
  delete from public.whatsapp_messages where lead_id = p_lead;
  delete from public.whatsapp_conversations where lead_id = p_lead;
  update public.call_logs set notes = null where lead_id = p_lead;
  update public.follow_ups set notes = null, status = case when status = 'PENDING' then 'CANCELLED' else status end where lead_id = p_lead;
  update public.lead_activities set summary = 'Record erased', metadata = '{}' where lead_id = p_lead;
  update public.lead_status_history set note = null where lead_id = p_lead;
  update public.lead_enquiries set external_id = null, referrer = null, page_url = null where lead_id = p_lead;
  perform public._audit(actor, 'LEAD_ERASED', 'lead', p_lead::text, jsonb_build_object('reason', p_reason));
end $$;

-- Lock the function surface: only signed-in users may call RPCs, and each RPC enforces its own role check.
revoke execute on all functions in schema public from public, anon;
grant execute on function public.is_admin(), public.is_active_user(), public.can_access_lead(uuid) to authenticated;
grant execute on function
  public.crm_assign_leads(uuid[], uuid, text), public.crm_distribute_leads(uuid[], uuid[]),
  public.crm_update_lead(uuid, integer, public.lead_stage, public.call_outcome, integer, text, public.lead_priority, text, timestamptz, public.follow_up_type, text, public.lead_priority, uuid, jsonb),
  public.crm_complete_follow_up(uuid, text), public.crm_reschedule_follow_up(uuid, timestamptz, text), public.crm_cancel_follow_up(uuid, text),
  public.crm_update_application(uuid, jsonb), public.crm_verify_admission(uuid, text, boolean), public.crm_reopen_lead(uuid, public.lead_stage, text),
  public.crm_mark_notifications_read(uuid[]), public.crm_update_my_profile(text, text),
  public.crm_update_counsellor(uuid, text, text, boolean, boolean, integer),
  public.crm_save_view(text, jsonb, boolean), public.crm_delete_view(uuid), public.crm_set_setting(text, jsonb),
  public.crm_resolve_duplicate(uuid, text), public.crm_erase_lead(uuid, text)
to authenticated;
