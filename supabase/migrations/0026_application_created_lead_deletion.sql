-- 0026 — delete a student lead together with the application it was created for (only when it provably was).
-- Additive and re-runnable. Edits no applied migration, deletes no existing row (the backfill below only INSERTS provenance rows).
--   * public.lead_provenance        : reliable creation provenance, written in the SAME transaction as the lead by crm_application_start_new().
--                                     Eligibility never relies on the lead source / campaign label (a label can be typed or imported; a provenance row cannot be forged by users).
--   * backfill                      : leads registered through an application BEFORE this migration are proven only by the append-only audit row
--                                     APPLICATION_STUDENT_REGISTERED written by the same RPC; those are marked evidence = AUDIT_BACKFILL. A lead with no proof is never eligible.
--   * _application_lead_assess()    : database-side eligibility. ALL of the following must hold: provenance; unsubmitted draft application; exactly one enquiry (the registration);
--                                     no other application, call, follow-up, note, WhatsApp, webhook, duplicate link, merge, stage progress, payment, fee or admission; only system activity.
--   * crm_application_delete_with_lead()       : administrator; one transaction (snapshot -> application -> lead via the existing crm_lead_delete_execute -> audit).
--   * crm_application_lead_request()           : counsellor asks an administrator to approve deleting the student lead (nothing is deleted).
--   * crm_application_lead_request_decide()    : administrator approves (runs the same atomic delete, re-checking everything) or rejects.
--   * crm_application_lead_request_withdraw()  : the counsellor withdraws a pending request.
-- Lead IDs (lead_code_seq) and application numbers (application_no_seq) are sequences: a deleted ID/number is never issued again.

-- ───────────────────────── 1. creation provenance ─────────────────────────
create table if not exists public.lead_provenance (
  lead_id uuid primary key references public.leads(id) on delete cascade,
  origin text not null check (origin in ('APPLICATION_REGISTRATION')),
  registered_by uuid references public.user_profiles(id) on delete set null,
  evidence text not null check (evidence in ('CREATED_ATOMICALLY', 'AUDIT_BACKFILL')),
  created_at timestamptz not null default now()
);
alter table public.lead_provenance enable row level security;
revoke all on public.lead_provenance from public, anon, authenticated;
drop policy if exists lead_provenance_admin_read on public.lead_provenance;
create policy lead_provenance_admin_read on public.lead_provenance for select to authenticated using (public.is_admin());
grant select on public.lead_provenance to authenticated;
drop trigger if exists trg_lead_provenance_immutable on public.lead_provenance;
create trigger trg_lead_provenance_immutable before update or delete on public.lead_provenance for each row execute function public.block_mutation();

-- Backfill from the only reliable pre-0026 evidence (append-only audit row written by crm_application_start_new in the same transaction as the lead).
insert into public.lead_provenance (lead_id, origin, registered_by, evidence, created_at)
select l.id, 'APPLICATION_REGISTRATION', au.actor_id, 'AUDIT_BACKFILL', au.created_at
  from public.audit_logs au
  join public.leads l on au.entity_id ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' and l.id = au.entity_id::uuid
 where au.action = 'APPLICATION_STUDENT_REGISTERED' and au.entity = 'lead'
on conflict (lead_id) do nothing;

-- ───────────────────────── 2. register columns, approval requests ─────────────────────────
alter table public.application_deletions add column if not exists lead_deleted boolean not null default false;
alter table public.application_deletions add column if not exists lead_deletion_request uuid;

create table if not exists public.lead_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null,
  reference_number text,
  lead_id uuid not null,
  lead_code text,
  student_name text,
  is_test boolean not null default false,
  requested_by uuid references public.user_profiles(id) on delete set null,
  requested_by_name text,
  reason text,
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'SUPERSEDED')),
  decided_by uuid references public.user_profiles(id) on delete set null,
  decided_by_name text,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);
create unique index if not exists lead_deletion_requests_one_pending on public.lead_deletion_requests (application_id) where status = 'PENDING';
create index if not exists lead_deletion_requests_status_idx on public.lead_deletion_requests (status, created_at desc);
alter table public.lead_deletion_requests enable row level security;
revoke all on public.lead_deletion_requests from public, anon, authenticated;
drop policy if exists lead_deletion_requests_read on public.lead_deletion_requests;
create policy lead_deletion_requests_read on public.lead_deletion_requests for select to authenticated using (public.is_admin() or requested_by = auth.uid());
grant select on public.lead_deletion_requests to authenticated;

-- A pending request is closed when its application disappears by any other route (e.g. the counsellor deletes the draft only).
create or replace function public._applications_request_supersede() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.lead_deletion_requests set status = 'SUPERSEDED', decided_at = now(), decision_note = 'The application was removed before this request was decided'
   where application_id = old.id and status = 'PENDING';
  return old;
end $$;
drop trigger if exists trg_applications_request_supersede on public.applications;
create trigger trg_applications_request_supersede after delete on public.applications for each row execute function public._applications_request_supersede();

-- ───────────────────────── 3. provenance is recorded when a student is registered with an application ─────────────────────────
create or replace function public.crm_application_start_new(p_method text, p_student jsonb, p_data jsonb default '{}'::jsonb, p_assign_to uuid default null, p_auto boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  actor uuid := public._require_active(); adm boolean := public.is_admin(); m text := upper(coalesce(trim(p_method), ''));
  nm text := nullif(regexp_replace(trim(coalesce(p_student ->> 'full_name', '')), '\s+', ' ', 'g'), '');
  mob text := public._norm_mobile(p_student ->> 'mobile'); em text := nullif(lower(trim(coalesce(p_student ->> 'email', ''))), '');
  test boolean := adm and coalesce((p_student ->> 'is_synthetic')::boolean, false); yr constant int := 2027;
  matches jsonb := '[]'::jsonb; hidden boolean := false; cand record; r jsonb; lid uuid; app jsonb; ap record; target public.user_profiles%rowtype;
begin
  if m not in ('ONLINE', 'OFFLINE') then raise exception 'Choose how the application will be completed: online or offline' using errcode = 'P0001'; end if;
  if nm is null or char_length(nm) < 2 then raise exception 'Enter the student''s full name' using errcode = 'P0001'; end if;
  if mob is null then raise exception 'Enter a valid 10-digit Indian mobile number' using errcode = 'P0001'; end if;
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address or leave it blank' using errcode = 'P0001'; end if;
  if octet_length(coalesce(p_data, '{}'::jsonb)::text) > 40000 then raise exception 'Application data is too large' using errcode = 'P0001'; end if;
  if not adm and (p_assign_to is not null or p_auto) then raise exception 'Only an administrator can choose the counsellor' using errcode = '42501'; end if;
  if p_assign_to is not null then
    select * into target from public.user_profiles where id = p_assign_to;
    if not found or target.role <> 'COUNSELLOR' or not target.is_active then raise exception 'Choose an active counsellor' using errcode = 'P0001'; end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('lead:' || mob, 0));            -- same lock the ingest core takes: two clicks / two users cannot both create the student

  -- existing student? same identity rule as the ingest core, inside the same Production/Test scope
  for cand in
    select l.id, l.lead_code, l.full_name, l.mobile, l.programme, l.stage, l.assigned_to, l.is_synthetic
      from public.leads l
     where l.deleted_at is null and l.admission_year = yr and l.is_synthetic = test
       and ((l.mobile = mob and public._names_alike(nm, l.full_name)) or (em is not null and lower(l.email) = em and public._names_alike(nm, l.full_name)))
     order by l.created_at limit 5
  loop
    if adm or cand.assigned_to is not distinct from actor then
      select a.id, a.reference_number, a.app_status into ap from public.applications a where a.lead_id = cand.id;
      matches := matches || jsonb_build_object('id', cand.id, 'lead_code', cand.lead_code, 'full_name', cand.full_name, 'mobile', cand.mobile, 'programme', cand.programme, 'stage', cand.stage,
        'assigned_to', cand.assigned_to, 'application_id', ap.id, 'reference_number', ap.reference_number, 'app_status', ap.app_status);
    else hidden := true; end if;
  end loop;
  if jsonb_array_length(matches) > 0 or hidden then
    return jsonb_build_object('created', false, 'duplicate', true, 'hidden', hidden and jsonb_array_length(matches) = 0, 'matches', matches);
  end if;

  r := public._ingest_core(jsonb_build_object('channel', 'MANUAL', 'acquisition_source', 'MANUAL', 'full_name', nm, 'mobile', mob, 'email', coalesce(em, ''),
        'programme', coalesce(nullif(p_student ->> 'programme', ''), nullif(p_data ->> 'programme_applied', ''), ''), 'state', coalesce(p_data ->> 'state', ''), 'district', coalesce(p_data ->> 'district', ''),
        'campaign_name', 'Admission application', 'enquiry_type', 'admission_application', 'is_synthetic', test), actor, adm and p_auto and p_assign_to is null);
  lid := (r ->> 'lead_id')::uuid;
  if not coalesce((r ->> 'is_new')::boolean, false) then      -- matched a student the scope/identity check above did not offer (e.g. other scope): refuse, roll back everything
    raise exception 'A student with these contact details already exists. Search for the student instead of registering a new one.' using errcode = 'P0001';
  end if;

  if not adm then                                              -- a counsellor owns the student they register (audited like any assignment)
    insert into public.lead_assignments (lead_id, assigned_to, assigned_by, method, reason) values (lid, actor, actor, 'MANUAL', 'Registered with an admission application');
    update public.leads set assigned_to = actor, assigned_at = now(), assigned_by = actor, version = version + 1 where id = lid;
    perform public._log_activity(lid, actor, 'ASSIGNED', 'Counsellor registered the student with an admission application', jsonb_build_object('to', actor, 'method', 'MANUAL'));
  elsif p_assign_to is not null then
    perform public._assign_one(lid, p_assign_to, actor, 'MANUAL', 'Assigned when the admission application was started');
  end if;

  insert into public.lead_provenance (lead_id, origin, registered_by, evidence) values (lid, 'APPLICATION_REGISTRATION', actor, 'CREATED_ATOMICALLY');   -- 0026: reliable provenance, written in this same transaction
  app := public.crm_application_create(lid, m, coalesce(p_data, '{}'::jsonb) || jsonb_build_object('full_name', nm, 'mobile', right(mob, 10)));
  perform public._audit(actor, 'APPLICATION_STUDENT_REGISTERED', 'lead', lid::text, jsonb_build_object('method', m, 'is_test', test));
  return jsonb_build_object('created', true, 'duplicate', false, 'lead_id', lid, 'lead_code', r ->> 'lead_code', 'application', app);
end $$;

-- ───────────────────────── 4. eligibility (database side; used by preview, request and execution) ─────────────────────────
create or replace function public._application_lead_assess(p_app uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a public.applications%rowtype; l public.leads%rowtype; pv public.lead_provenance%rowtype; reasons text[]; st text;
begin
  select * into a from public.applications where id = p_app;
  if not found then return jsonb_build_object('eligible', false, 'reasons', jsonb_build_array('application not found'), 'evidence', null, 'registered_by', null); end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found then return jsonb_build_object('eligible', false, 'reasons', jsonb_build_array('student lead not found'), 'evidence', null, 'registered_by', null); end if;
  select * into pv from public.lead_provenance where lead_id = l.id;
  st := coalesce(a.app_status, case when a.submitted_at is not null then 'SUBMITTED' else 'TRACKED' end);
  reasons := array_remove(array[
    case when pv.lead_id is null then 'this is an existing student record, not a student created through application registration' end,
    case when st not in ('DRAFT', 'AWAITING_FORM') or a.submitted_at is not null or a.submitted_data is not null or a.pdf_snapshot_path is not null or l.application_submitted_at is not null
         then 'the application has been submitted or processed' end,
    case when (select count(*) from public.applications x where x.lead_id = l.id) <> 1 then 'the student has another application' end,
    case when (select count(*) from public.lead_enquiries e where e.lead_id = l.id) <> 1
           or exists (select 1 from public.lead_enquiries e where e.lead_id = l.id and (e.enquiry_type is distinct from 'admission_application' or e.was_duplicate or e.channel <> 'MANUAL'))
         then 'the student has an independent enquiry' end,
    case when exists (select 1 from public.call_logs c where c.lead_id = l.id) then 'calls are recorded' end,
    case when exists (select 1 from public.follow_ups f where f.lead_id = l.id) then 'follow-ups exist' end,
    case when exists (select 1 from public.lead_notes n where n.lead_id = l.id) then 'counsellor notes exist' end,
    case when exists (select 1 from public.whatsapp_messages m where m.lead_id = l.id) or exists (select 1 from public.whatsapp_conversations c where c.lead_id = l.id)
         then 'WhatsApp communication exists' end,
    case when exists (select 1 from public.webhook_events w where w.lead_id = l.id) then 'external messages are linked to the student' end,
    case when exists (select 1 from public.lead_status_history h where h.lead_id = l.id and h.previous_stage is not null and h.note is distinct from 'Online application started')
           or l.stage not in ('NEW_LEAD', 'APPLICATION_STARTED') then 'the student has progressed through the pipeline' end,
    case when exists (select 1 from public.lead_activities x where x.lead_id = l.id and x.kind not in ('LEAD_RECEIVED', 'ASSIGNED', 'REASSIGNED', 'LEAD_DELETION_REQUESTED')) then 'other activity is recorded' end,
    case when exists (select 1 from public.duplicate_candidates d where d.lead_id = l.id or d.matched_lead_id = l.id) or exists (select 1 from public.leads m where m.merged_into = l.id)
           or l.merged_into is not null then 'the student is linked to another student record' end,
    case when a.fee_status <> 'NOT_STARTED' or a.payment_reference is not null then 'a payment or fee verification is recorded' end,
    case when exists (select 1 from public.admissions ad where ad.lead_id = l.id) or l.admission_confirmed_at is not null then 'the student has an admission record' end
  ], null);
  return jsonb_build_object('eligible', cardinality(reasons) = 0, 'reasons', to_jsonb(reasons), 'evidence', pv.evidence, 'registered_by', pv.registered_by);
end $$;

-- ───────────────────────── 5. preview: the application verdict plus the lead-deletion verdict ─────────────────────────
create or replace function public.crm_application_delete_preview(p_app uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); v jsonb; ve jsonb; rs text[]; ok boolean; pend record; mode text; blk text;
begin
  v := public._application_assess(p_app, actor, adm);
  ve := public._application_lead_assess(p_app);
  select array_agg(x) into rs from jsonb_array_elements_text(ve -> 'reasons') x;
  rs := coalesce(rs, '{}');
  ok := (ve ->> 'eligible')::boolean and v ->> 'verdict' = 'DELETE' and (v ->> 'can_act')::boolean;
  if ok and not adm and (ve ->> 'registered_by')::uuid is distinct from actor then ok := false; rs := rs || 'the student was registered by another user'; end if;
  mode := case when not ok then 'NONE' when adm then 'DIRECT' else 'REQUEST' end;
  blk := case when ok then null when v ->> 'verdict' <> 'DELETE' then 'Only an unsubmitted draft application can be deleted together with its student.'
              when cardinality(rs) > 0 then 'The student record is kept: ' || array_to_string(rs, '; ') || '.' else coalesce(v ->> 'block_reason', 'The student record cannot be deleted.') end;
  select r.id, r.created_at, r.requested_by_name into pend from public.lead_deletion_requests r where r.application_id = p_app and r.status = 'PENDING';
  return v || jsonb_build_object('lead_deletion', jsonb_build_object('eligible', ok, 'mode', mode, 'reasons', to_jsonb(rs), 'evidence', ve -> 'evidence', 'block_reason', blk,
      'pending_request', case when pend.id is null then null else jsonb_build_object('id', pend.id, 'requested_at', pend.created_at, 'requested_by_name', pend.requested_by_name) end));
end $$;

-- ───────────────────────── 6. the atomic combined delete (shared by the administrator and by an approved request) ─────────────────────────
create or replace function public._application_delete_with_lead_core(p_app uuid, p_actor uuid, p_reason text, p_expected text, p_request uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a public.applications%rowtype; l public.leads%rowtype; v jsonb; ve jsonb; hist jsonb; paths text[]; me text; rsn text := left(nullif(trim(coalesce(p_reason, '')), ''), 300); res jsonb; sc text; why text;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found' using errcode = 'P0001'; end if;
  select * into l from public.leads where id = a.lead_id for update;
  v := public._application_assess(p_app, p_actor, true);
  if v ->> 'verdict' <> 'DELETE' then raise exception 'Only an unsubmitted draft application can be deleted together with its student.' using errcode = 'P0001'; end if;
  ve := public._application_lead_assess(p_app);
  if not (ve ->> 'eligible')::boolean then
    select string_agg(x, '; ') into why from jsonb_array_elements_text(ve -> 'reasons') x;
    raise exception 'The student record cannot be deleted: %.', why using errcode = 'P0001';
  end if;
  if coalesce(p_expected, '') is distinct from coalesce(a.reference_number, '') then raise exception 'The confirmation does not match this application. Reload and try again.' using errcode = 'P0001'; end if;
  select full_name into me from public.user_profiles where id = p_actor;
  select coalesce(jsonb_agg(jsonb_build_object('event', h.event, 'at', h.created_at, 'actor', h.actor_id) order by h.created_at), '[]'::jsonb) into hist
    from (select * from public.application_history where application_id = a.id order by created_at desc limit 200) h;
  select coalesce(array_agg(d.storage_path), '{}') into paths from public.application_documents d where d.application_id = a.id;
  if a.pdf_snapshot_path is not null then paths := paths || a.pdf_snapshot_path; end if;
  insert into public.application_deletions (application_id, reference_number, lead_id, lead_code, student_name, programme, method, status_at_deletion, completion_pct, counsellor_id, counsellor_name,
      created_by, deleted_by, deleted_by_name, reason, document_count, documents, history, lead_stage_before, lead_stage_after, is_test, lead_deleted, lead_deletion_request)
    values (a.id, a.reference_number, l.id, l.lead_code, l.full_name, a.programme, a.method, v ->> 'status', a.completion_pct, nullif(v ->> 'counsellor_id', '')::uuid, v ->> 'counsellor_name',
      a.created_by, p_actor, me, rsn, (v ->> 'document_count')::integer, v -> 'documents', hist, l.stage::text, 'LEAD_DELETED', l.is_synthetic, true, p_request);
  if cardinality(paths) > 0 then
    insert into public.storage_cleanup_queue (path, application_ref) select p, a.reference_number from unnest(paths) p on conflict (path) do nothing;
  end if;
  if p_request is not null then
    update public.lead_deletion_requests set status = 'APPROVED', decided_by = p_actor, decided_by_name = me, decided_at = now() where id = p_request and status = 'PENDING';
  else
    update public.lead_deletion_requests set status = 'SUPERSEDED', decided_at = now(), decision_note = 'An administrator deleted the application and student directly' where application_id = a.id and status = 'PENDING';
  end if;
  perform set_config('app.maintenance', 'on', true);
  delete from public.applications where id = a.id;
  sc := case when l.is_synthetic then 'TEST' else 'PRODUCTION' end;
  res := public.crm_lead_delete_execute(array[l.id], sc, 'DELETE LEAD', true, coalesce(rsn, 'Student created for a deleted application'));   -- the existing secure lead deletion: scope, protection, cascade, import-batch bookkeeping, audit
  if coalesce((res ->> 'deleted')::integer, 0) <> 1 then raise exception 'The student record could not be deleted. Nothing was changed.' using errcode = 'P0001'; end if;
  perform set_config('app.maintenance', '', true);
  perform public._audit(p_actor, 'APPLICATION_AND_LEAD_DELETED', 'application', a.id::text, jsonb_build_object('reference', a.reference_number, 'lead_code', l.lead_code, 'status', v ->> 'status',
    'method', a.method, 'documents', (v ->> 'document_count')::integer, 'reason', rsn, 'evidence', ve ->> 'evidence', 'request', p_request, 'is_test', l.is_synthetic));
  if l.assigned_to is not null and l.assigned_to <> p_actor then
    perform public._notify(l.assigned_to, 'LEAD_DELETED', 'Student and application deleted', l.lead_code || ' — ' || coalesce(a.reference_number, 'application'), null, '/counsellor/applications');
  end if;
  return jsonb_build_object('action', 'DELETED_WITH_LEAD', 'reference_number', a.reference_number, 'lead_id', l.id, 'lead_code', l.lead_code, 'files_queued', cardinality(paths), 'lead_deleted', true);
end $$;

create or replace function public.crm_application_delete_with_lead(p_app uuid, p_reason text, p_expected_reference text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin();
begin return public._application_delete_with_lead_core(p_app, actor, p_reason, p_expected_reference, null); end $$;

-- ───────────────────────── 7. counsellor request / administrator decision ─────────────────────────
create or replace function public.crm_application_lead_request(p_app uuid, p_reason text, p_expected_reference text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); a public.applications%rowtype; l public.leads%rowtype; v jsonb; ve jsonb; rsn text := left(nullif(trim(coalesce(p_reason, '')), ''), 300); me text; ex public.lead_deletion_requests%rowtype; rid uuid; why text;
begin
  if public.is_admin() then raise exception 'Administrators delete the student directly.' using errcode = 'P0001'; end if;
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  v := public._application_assess(p_app, actor, false);                                  -- raises for an application the caller cannot see
  if v ->> 'verdict' <> 'DELETE' or not (v ->> 'can_act')::boolean then raise exception '%', coalesce(v ->> 'block_reason', 'This application cannot be deleted') using errcode = 'P0001'; end if;
  ve := public._application_lead_assess(p_app);
  if not (ve ->> 'eligible')::boolean then
    select string_agg(x, '; ') into why from jsonb_array_elements_text(ve -> 'reasons') x;
    raise exception 'The student record cannot be deleted: %.', why using errcode = 'P0001';
  end if;
  if (ve ->> 'registered_by')::uuid is distinct from actor then raise exception 'Only the counsellor who registered this student can request its deletion.' using errcode = 'P0001'; end if;
  if coalesce(p_expected_reference, '') is distinct from coalesce(a.reference_number, '') then raise exception 'The confirmation does not match this application. Reload and try again.' using errcode = 'P0001'; end if;
  select * into ex from public.lead_deletion_requests where application_id = a.id and status = 'PENDING';
  if found then return jsonb_build_object('action', 'REQUESTED', 'request_id', ex.id, 'existing', true); end if;
  select * into l from public.leads where id = a.lead_id;
  select full_name into me from public.user_profiles where id = actor;
  insert into public.lead_deletion_requests (application_id, reference_number, lead_id, lead_code, student_name, is_test, requested_by, requested_by_name, reason)
    values (a.id, a.reference_number, l.id, l.lead_code, l.full_name, l.is_synthetic, actor, me, rsn) returning id into rid;
  perform public._audit(actor, 'APPLICATION_LEAD_DELETION_REQUESTED', 'application', a.id::text, jsonb_build_object('reference', a.reference_number, 'lead_code', l.lead_code, 'request', rid, 'reason', rsn));
  perform public._log_activity(l.id, actor, 'LEAD_DELETION_REQUESTED', 'Counsellor asked an administrator to delete this student with the draft application', jsonb_build_object('request', rid));
  perform public._notify_admins('LEAD_DELETION_REQUEST', 'Student deletion needs approval', coalesce(me, 'A counsellor') || ' asks to delete ' || l.lead_code || ' with ' || coalesce(a.reference_number, 'a draft application'),
                                null, '/admin/applications', 'ldr:' || rid::text);
  return jsonb_build_object('action', 'REQUESTED', 'request_id', rid, 'existing', false);
end $$;

create or replace function public.crm_application_lead_request_decide(p_request uuid, p_approve boolean, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); r public.lead_deletion_requests%rowtype; note text := left(nullif(trim(coalesce(p_note, '')), ''), 300); me text; res jsonb;
begin
  select * into r from public.lead_deletion_requests where id = p_request for update;
  if not found then raise exception 'Request not found' using errcode = 'P0001'; end if;
  if r.status <> 'PENDING' then raise exception 'This request has already been %.', lower(r.status) using errcode = 'P0001'; end if;
  if coalesce(p_approve, false) then
    res := public._application_delete_with_lead_core(r.application_id, actor, coalesce(note, r.reason), r.reference_number, r.id);   -- re-checks every condition at approval time; any failure rolls everything back
    perform public._notify(r.requested_by, 'LEAD_DELETION_APPROVED', 'Deletion approved', coalesce(r.lead_code, 'Student') || ' and ' || coalesce(r.reference_number, 'the application') || ' were deleted', null, '/counsellor/applications');
    return res || jsonb_build_object('request_id', r.id, 'status', 'APPROVED');
  end if;
  select full_name into me from public.user_profiles where id = actor;
  update public.lead_deletion_requests set status = 'REJECTED', decided_by = actor, decided_by_name = me, decided_at = now(), decision_note = note where id = r.id;
  perform public._audit(actor, 'APPLICATION_LEAD_DELETION_REJECTED', 'application', r.application_id::text, jsonb_build_object('reference', r.reference_number, 'lead_code', r.lead_code, 'request', r.id, 'note', note));
  perform public._notify(r.requested_by, 'LEAD_DELETION_REJECTED', 'Deletion not approved', coalesce(r.lead_code, 'Student') || ' is kept' || coalesce(' — ' || note, ''), r.lead_id, '/counsellor/leads/' || r.lead_id);
  return jsonb_build_object('action', 'REJECTED', 'request_id', r.id, 'status', 'REJECTED');
end $$;

create or replace function public.crm_application_lead_request_withdraw(p_request uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); r public.lead_deletion_requests%rowtype;
begin
  select * into r from public.lead_deletion_requests where id = p_request for update;
  if not found or (r.requested_by is distinct from actor and not public.is_admin()) then raise exception 'Request not found' using errcode = 'P0001'; end if;
  if r.status <> 'PENDING' then raise exception 'This request has already been %.', lower(r.status) using errcode = 'P0001'; end if;
  update public.lead_deletion_requests set status = 'CANCELLED', decided_at = now(), decision_note = 'Withdrawn by the requester' where id = r.id;
  perform public._audit(actor, 'APPLICATION_LEAD_DELETION_WITHDRAWN', 'application', r.application_id::text, jsonb_build_object('reference', r.reference_number, 'lead_code', r.lead_code, 'request', r.id));
  return jsonb_build_object('action', 'WITHDRAWN', 'request_id', r.id, 'status', 'CANCELLED');
end $$;

-- ───────────────────────── 8. statistics: pending approvals ─────────────────────────
create or replace function public.crm_application_stats(p_scope text default 'PRODUCTION') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); r jsonb; pend integer;
begin
  select jsonb_build_object(
    'total_submitted', count(*) filter (where a.app_status is distinct from 'WITHDRAWN' and (a.submitted_at is not null or a.app_status in ('SUBMITTED','FORM_RECEIVED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED'))),
    'online_submitted', count(*) filter (where a.method = 'ONLINE' and a.app_status in ('SUBMITTED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED')),
    'offline_received', count(*) filter (where a.method = 'OFFLINE' and a.app_status in ('FORM_RECEIVED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED')),
    'drafts', count(*) filter (where a.app_status = 'DRAFT'),
    'awaiting_offline', count(*) filter (where a.app_status = 'AWAITING_FORM'),
    'under_review', count(*) filter (where a.app_status = 'UNDER_REVIEW'),
    'documents_pending', count(*) filter (where a.app_status = 'DOCUMENTS_PENDING'),
    'approved', count(*) filter (where a.app_status = 'APPROVED'),
    'rejected', count(*) filter (where a.app_status = 'REJECTED'),
    'cancelled', count(*) filter (where a.app_status = 'WITHDRAWN')) into r
  from public.applications a join public.leads l on l.id = a.lead_id
  where l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and (adm or l.assigned_to = actor)
    and (a.app_status is not null or a.submitted_at is not null);
  select count(*) into pend from public.lead_deletion_requests q join public.leads l on l.id = q.lead_id
   where q.status = 'PENDING' and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and (adm or q.requested_by = actor);
  return r || jsonb_build_object('deletion_requests_pending', pend);
end $$;

-- ───────────────────────── 9. privileges ─────────────────────────
revoke all on function public._applications_request_supersede(), public._application_lead_assess(uuid), public._application_delete_with_lead_core(uuid, uuid, text, text, uuid),
  public.crm_application_delete_with_lead(uuid, text, text), public.crm_application_lead_request(uuid, text, text), public.crm_application_lead_request_decide(uuid, boolean, text),
  public.crm_application_lead_request_withdraw(uuid), public.crm_application_delete_preview(uuid), public.crm_application_stats(text), public.crm_application_start_new(text, jsonb, jsonb, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.crm_application_delete_with_lead(uuid, text, text), public.crm_application_lead_request(uuid, text, text), public.crm_application_lead_request_decide(uuid, boolean, text),
  public.crm_application_lead_request_withdraw(uuid), public.crm_application_delete_preview(uuid), public.crm_application_stats(text), public.crm_application_start_new(text, jsonb, jsonb, uuid, boolean) to authenticated;

-- realtime: administrators / the requesting counsellor see requests appear and resolve without a reload (RLS still applies to every event)
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lead_deletion_requests') then
    begin alter publication supabase_realtime add table public.lead_deletion_requests; exception when others then null; end;
  end if;
end $$;

notify pgrst, 'reload schema';
