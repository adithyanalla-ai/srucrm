-- 0019 — online and offline admission applications (SRU Admission Application Form 2027–28).
-- Additive and idempotent. EXTENDS the existing public.applications table (one row per lead, unchanged ids, existing rows keep working); deletes and overwrites nothing.
--
--   * permanent, database-generated application numbers (SRU-APP-2027-000001) from a sequence — concurrency-safe, never changed once issued
--   * application method (ONLINE / OFFLINE), workflow status, draft form data (versioned JSON, template SRU-ADM-2027-28.v1), frozen submitted snapshot
--   * application_documents (replacement history + verification status) and application_history (append-only) — files live in a PRIVATE storage bucket
--   * RPCs (SECURITY DEFINER, authenticated only): administrators for everything; counsellors only for leads assigned to them; approval/rejection/verification admin-only
--   * submission / offline form received moves the lead to APPLICATION_SUBMITTED using the existing never-regress rule; approval NEVER confirms an admission
--   * Production / Test isolation preserved (the test flag is the lead's own)

-- ───────────────────────── number sequence ─────────────────────────
create sequence if not exists public.application_no_seq;
create or replace function public._next_application_no() returns text
language sql volatile set search_path = public as $$ select 'SRU-APP-2027-' || lpad(nextval('public.application_no_seq')::text, 6, '0') $$;

-- ───────────────────────── applications: new columns ─────────────────────────
alter table public.applications
  add column if not exists method text,
  add column if not exists app_status text,
  add column if not exists template_version text,
  add column if not exists academic_session text,
  add column if not exists form_data jsonb not null default '{}'::jsonb,
  add column if not exists data_version integer not null default 1,
  add column if not exists completion_pct integer not null default 0,
  add column if not exists submitted_data jsonb,
  add column if not exists pdf_snapshot_path text,
  add column if not exists pdf_snapshot_at timestamptz,
  add column if not exists offline_form_received_at timestamptz,
  add column if not exists created_by uuid references public.user_profiles(id) on delete set null,
  add column if not exists assigned_counsellor uuid references public.user_profiles(id) on delete set null,
  add column if not exists reviewed_by uuid references public.user_profiles(id) on delete set null,
  add column if not exists reviewed_at timestamptz,
  add column if not exists review_remarks text,
  add column if not exists payment_reference text;
do $$ begin
  alter table public.applications add constraint applications_method_chk check (method is null or method in ('ONLINE','OFFLINE'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.applications add constraint applications_app_status_chk check (app_status is null or app_status in
    ('DRAFT','AWAITING_FORM','SUBMITTED','FORM_RECEIVED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED','WITHDRAWN'));
exception when duplicate_object then null; end $$;
create index if not exists applications_status_idx on public.applications (app_status, method);
create index if not exists applications_counsellor_idx on public.applications (assigned_counsellor);

-- The number is permanent; the submitted snapshot can never be edited.
create or replace function public._applications_guard() returns trigger language plpgsql as $$
begin
  if old.reference_number is not null and new.reference_number is distinct from old.reference_number then
    raise exception 'The application number is permanent and cannot be changed' using errcode = 'P0001'; end if;
  if old.submitted_data is not null and new.submitted_data is distinct from old.submitted_data then
    raise exception 'A submitted application snapshot cannot be edited' using errcode = 'P0001'; end if;
  if new.lead_id is distinct from old.lead_id then raise exception 'An application cannot be moved to another lead' using errcode = 'P0001'; end if;
  return new;
end $$;
drop trigger if exists trg_applications_guard on public.applications;
create trigger trg_applications_guard before update on public.applications for each row execute function public._applications_guard();

-- ───────────────────────── documents & history ─────────────────────────
create table if not exists public.application_documents (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  kind text not null check (kind in ('PHOTO','CLASS10','CLASS12','DIPLOMA_DEGREE','TC','MIGRATION','ID_PROOF','CATEGORY_CERT','ENTRANCE_SCORECARD','OTHER','COMPLETED_FORM')),
  storage_path text not null unique,
  file_name text not null,
  mime text not null check (mime in ('application/pdf','image/jpeg','image/png')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 4194304),
  status text not null default 'PENDING' check (status in ('PENDING','VERIFIED','REJECTED')),
  status_note text,
  version integer not null default 1,
  is_current boolean not null default true,
  superseded_at timestamptz,
  uploaded_by uuid references public.user_profiles(id) on delete set null,
  uploaded_at timestamptz not null default now(),
  verified_by uuid references public.user_profiles(id) on delete set null,
  verified_at timestamptz
);
create index if not exists application_documents_app_idx on public.application_documents (application_id, kind, is_current);
create unique index if not exists application_documents_one_current on public.application_documents (application_id, kind) where is_current and kind <> 'OTHER';

create table if not exists public.application_history (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.applications(id) on delete cascade,
  actor_id uuid references public.user_profiles(id) on delete set null,
  event text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists application_history_app_idx on public.application_history (application_id, created_at desc);
drop trigger if exists trg_application_history_immutable on public.application_history;
create trigger trg_application_history_immutable before update or delete on public.application_history for each row execute function public.block_mutation();

alter table public.application_documents enable row level security;
alter table public.application_history enable row level security;
drop policy if exists application_documents_read on public.application_documents;
create policy application_documents_read on public.application_documents for select to authenticated
  using (exists (select 1 from public.applications a where a.id = application_id and public.can_access_lead(a.lead_id)));
drop policy if exists application_history_read on public.application_history;
create policy application_history_read on public.application_history for select to authenticated
  using (exists (select 1 from public.applications a where a.id = application_id and public.can_access_lead(a.lead_id)));
revoke all on public.application_documents, public.application_history from public, anon, authenticated;
grant select on public.application_documents, public.application_history to authenticated;

-- Realtime (each subscriber only receives rows their SELECT policy allows) — skipped silently where the publication does not exist
do $$ declare t text; begin
  foreach t in array array['application_documents','application_history'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null; when undefined_object then null; end;
  end loop;
end $$;

-- Private storage bucket for student documents: never public; no storage policy exists for clients, so only the server (service role, after the
-- authorisation RPCs above) can read or write, and downloads are short-lived signed URLs.
do $$ begin
  if to_regclass('storage.buckets') is not null then
    begin
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
        values ('application-documents', 'application-documents', false, 4194304, array['application/pdf','image/jpeg','image/png'])
        on conflict (id) do update set public = false, file_size_limit = 4194304, allowed_mime_types = array['application/pdf','image/jpeg','image/png'];
    exception when undefined_column then
      insert into storage.buckets (id, name, public) values ('application-documents', 'application-documents', false) on conflict (id) do update set public = false;
    end;
  end if;
end $$;

-- ───────────────────────── internal helpers (never granted) ─────────────────────────
create or replace function public._app_event(p_app uuid, p_actor uuid, p_event text, p_details jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = public as $$
  insert into public.application_history (application_id, actor_id, event, details) values (p_app, p_actor, p_event, coalesce(p_details, '{}'::jsonb))
$$;

-- Submitted online / offline form received: move the lead to APPLICATION_SUBMITTED with the same never-regress rule used elsewhere.
create or replace function public._app_lead_submitted(p_lead uuid, p_actor uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare l public.leads%rowtype;
begin
  select * into l from public.leads where id = p_lead for update;
  if not found then return; end if;
  if not public._is_closed(l.stage) and public._stage_rank(l.stage) < 7 then
    insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note) values (p_lead, l.stage, 'APPLICATION_SUBMITTED', p_actor, p_note);
    update public.leads set stage = 'APPLICATION_SUBMITTED', application_status = 'SUBMITTED', application_submitted_at = coalesce(application_submitted_at, now()),
      first_contacted_at = coalesce(first_contacted_at, now()), first_interested_at = coalesce(first_interested_at, now()), first_qualified_at = coalesce(first_qualified_at, now()),
      version = version + 1 where id = p_lead;
  else
    update public.leads set application_status = 'SUBMITTED', application_submitted_at = coalesce(application_submitted_at, now()), version = version + 1
      where id = p_lead and (application_status <> 'SUBMITTED' or application_submitted_at is null);
  end if;
  perform public._notify_admins('APPLICATION_SUBMITTED', 'Application submitted', l.full_name || ' (' || l.lead_code || ')', p_lead, '/admin/leads/' || p_lead);
end $$;

-- ───────────────────────── create (idempotent) ─────────────────────────
create or replace function public.crm_application_create(p_lead uuid, p_method text, p_data jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); l public.leads%rowtype; a public.applications%rowtype; m text := upper(coalesce(trim(p_method), ''));
begin
  if m not in ('ONLINE', 'OFFLINE') then raise exception 'Choose how the application will be completed: online or offline' using errcode = 'P0001'; end if;
  if octet_length(coalesce(p_data, '{}'::jsonb)::text) > 40000 then raise exception 'Application data is too large' using errcode = 'P0001'; end if;
  select * into l from public.leads where id = p_lead and deleted_at is null for update;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Lead not found or access denied' using errcode = '42501'; end if;
  if public._is_closed(l.stage) then raise exception 'This lead is closed. Reopen it before creating an application.' using errcode = 'P0001'; end if;
  if l.stage = 'ADMISSION_CONFIRMED' and not adm then raise exception 'Admission already confirmed' using errcode = 'P0001'; end if;
  select * into a from public.applications where lead_id = p_lead for update;
  if found and a.app_status is not null then                                              -- repeated click / repeated request: nothing is created twice
    return jsonb_build_object('id', a.id, 'reference_number', a.reference_number, 'method', a.method, 'status', a.app_status, 'existing', true);
  end if;
  if not found then
    insert into public.applications (lead_id, started_at, programme, method, app_status, template_version, academic_session, form_data, created_by, updated_by, assigned_counsellor)
      values (p_lead, now(), l.programme, m, case when m = 'ONLINE' then 'DRAFT' else 'AWAITING_FORM' end, 'SRU-ADM-2027-28.v1', '2027-28',
              coalesce(p_data, '{}'::jsonb), actor, actor, l.assigned_to) returning * into a;
  else                                                                                  -- adopt a row created by manual application tracking: nothing is lost
    update public.applications set method = m, app_status = case when submitted_at is not null then 'SUBMITTED' when m = 'ONLINE' then 'DRAFT' else 'AWAITING_FORM' end,
        template_version = 'SRU-ADM-2027-28.v1', academic_session = '2027-28', form_data = coalesce(p_data, '{}'::jsonb), created_by = coalesce(created_by, actor), updated_by = actor,
        assigned_counsellor = l.assigned_to, started_at = coalesce(started_at, now())
      where id = a.id returning * into a;
  end if;
  if a.reference_number is null then update public.applications set reference_number = public._next_application_no() where id = a.id returning * into a; end if;
  if m = 'ONLINE' and not public._is_closed(l.stage) and public._stage_rank(l.stage) < 6 then
    insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note) values (p_lead, l.stage, 'APPLICATION_STARTED', actor, 'Online application started');
    update public.leads set stage = 'APPLICATION_STARTED', application_status = case when application_status = 'NOT_STARTED' then 'STARTED' else application_status end,
        first_contacted_at = coalesce(first_contacted_at, now()), first_interested_at = coalesce(first_interested_at, now()), first_qualified_at = coalesce(first_qualified_at, now()), version = version + 1
      where id = p_lead;
  end if;
  perform public._app_event(a.id, actor, 'CREATED', jsonb_build_object('method', m, 'reference', a.reference_number));
  perform public._audit(actor, 'APPLICATION_CREATED', 'application', a.id::text, jsonb_build_object('method', m, 'reference', a.reference_number));
  return jsonb_build_object('id', a.id, 'reference_number', a.reference_number, 'method', a.method, 'status', a.app_status, 'existing', false);
end $$;

-- ───────────────────────── save draft ─────────────────────────
create or replace function public.crm_application_save(p_app uuid, p_data jsonb, p_completion integer default null, p_expected_version integer default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; l public.leads%rowtype; merged jsonb;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  if a.method is distinct from 'ONLINE' or a.app_status is distinct from 'DRAFT' then raise exception 'Only a draft online application can be edited' using errcode = 'P0001'; end if;
  if p_expected_version is not null and p_expected_version <> a.data_version then raise exception 'version_conflict' using errcode = '40001'; end if;
  merged := coalesce(a.form_data, '{}'::jsonb) || coalesce(jsonb_strip_nulls(p_data), '{}'::jsonb);
  if octet_length(merged::text) > 40000 then raise exception 'Application data is too large' using errcode = 'P0001'; end if;
  update public.applications set form_data = merged, data_version = data_version + 1, completion_pct = least(100, greatest(0, coalesce(p_completion, completion_pct))), updated_by = actor
    where id = a.id returning * into a;
  perform public._app_event(a.id, actor, 'DRAFT_SAVED', jsonb_build_object('completion', a.completion_pct));
  return jsonb_build_object('id', a.id, 'data_version', a.data_version, 'completion_pct', a.completion_pct);
end $$;

-- ───────────────────────── submit online (idempotent) ─────────────────────────
create or replace function public.crm_application_submit(p_app uuid, p_completion integer default 100) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; l public.leads%rowtype; fd jsonb; filled text[] := '{}'; digits text;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null for update;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  if a.method is distinct from 'ONLINE' then raise exception 'Only an online application is submitted this way; upload the completed form for an offline application' using errcode = 'P0001'; end if;
  if a.app_status <> 'DRAFT' then return jsonb_build_object('id', a.id, 'status', a.app_status, 'already_submitted', true, 'reference_number', a.reference_number); end if;   -- repeated submit
  fd := a.form_data;
  if coalesce(fd ->> 'full_name', '') = '' or coalesce(fd ->> 'mobile', '') = '' or coalesce(fd ->> 'programme_applied', '') = '' or coalesce(fd ->> 'declaration_confirmed', '') <> 'true' then
    raise exception 'Complete the mandatory fields and confirm the declaration before submitting' using errcode = 'P0001'; end if;
  update public.applications set app_status = 'SUBMITTED', submitted_at = coalesce(submitted_at, now()), submitted_data = fd, completion_pct = 100,
      programme = coalesce(nullif(fd ->> 'programme_applied', ''), programme),
      document_status = case when document_status = 'NOT_STARTED' then 'PENDING' else document_status end,
      eligibility_status = case when eligibility_status = 'NOT_STARTED' then 'PENDING' else eligibility_status end, updated_by = actor
    where id = a.id returning * into a;
  -- complete (never overwrite) the lead's own details
  digits := regexp_replace(coalesce(fd ->> 'alternate_mobile', ''), '\D', '', 'g');
  if length(digits) = 10 and coalesce(l.alternate_mobile, '') = '' then update public.leads set alternate_mobile = '+91' || digits where id = l.id; filled := filled || 'alternate_mobile'; end if;
  if coalesce(l.email, '') = '' and coalesce(fd ->> 'email', '') <> '' then update public.leads set email = lower(fd ->> 'email') where id = l.id; filled := filled || 'email'; end if;
  if coalesce(l.state, '') = '' and coalesce(fd ->> 'state', '') <> '' then update public.leads set state = fd ->> 'state' where id = l.id; filled := filled || 'state'; end if;
  if coalesce(l.district, '') = '' and coalesce(fd ->> 'district', '') <> '' then update public.leads set district = fd ->> 'district' where id = l.id; filled := filled || 'district'; end if;
  if coalesce(l.programme, '') = '' and coalesce(fd ->> 'programme_applied', '') <> '' then update public.leads set programme = fd ->> 'programme_applied' where id = l.id; filled := filled || 'programme'; end if;
  perform public._app_lead_submitted(a.lead_id, actor, 'Online application submitted');
  if cardinality(filled) > 0 then perform public._log_activity(a.lead_id, actor, 'LEAD_COMPLETED_FROM_APPLICATION', 'Empty lead details completed from the application', jsonb_build_object('fields', filled)); end if;
  perform public._app_event(a.id, actor, 'SUBMITTED', jsonb_build_object('reference', a.reference_number, 'lead_fields_completed', filled));
  perform public._log_activity(a.lead_id, actor, 'APPLICATION_SUBMITTED', 'Online application ' || a.reference_number || ' submitted', jsonb_build_object('reference', a.reference_number));
  perform public._audit(actor, 'APPLICATION_SUBMITTED', 'application', a.id::text, jsonb_build_object('method', 'ONLINE', 'reference', a.reference_number));
  return jsonb_build_object('id', a.id, 'status', a.app_status, 'already_submitted', false, 'reference_number', a.reference_number);
end $$;

-- ───────────────────────── documents ─────────────────────────
create or replace function public.crm_application_register_document(p_app uuid, p_kind text, p_path text, p_name text, p_mime text, p_size integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; l public.leads%rowtype; d public.application_documents%rowtype;
        k text := upper(coalesce(trim(p_kind), '')); ver integer; replaced integer := 0; first_form boolean := false; nm text := left(regexp_replace(coalesce(p_name, 'document'), '[\r\n\t/\\]', '_', 'g'), 160);
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  if k not in ('PHOTO','CLASS10','CLASS12','DIPLOMA_DEGREE','TC','MIGRATION','ID_PROOF','CATEGORY_CERT','ENTRANCE_SCORECARD','OTHER','COMPLETED_FORM') then raise exception 'Unknown document type' using errcode = 'P0001'; end if;
  if p_mime not in ('application/pdf','image/jpeg','image/png') then raise exception 'Only PDF, JPG and PNG files are accepted' using errcode = 'P0001'; end if;
  if p_size is null or p_size < 1 or p_size > 4194304 then raise exception 'Files must be 4 MB or smaller' using errcode = 'P0001'; end if;
  if p_path is null or left(p_path, length(p_app::text) + 1) <> p_app::text || '/' or p_path ~ '\.\.' then raise exception 'Invalid storage path' using errcode = 'P0001'; end if;
  if a.app_status is null or a.app_status in ('WITHDRAWN') or (not adm and a.app_status in ('APPROVED','REJECTED')) then raise exception 'Documents can no longer be added to this application' using errcode = 'P0001'; end if;
  if k = 'COMPLETED_FORM' and a.method is distinct from 'OFFLINE' then raise exception 'A completed form can only be uploaded for an offline application' using errcode = 'P0001'; end if;
  if k <> 'OTHER' then
    select coalesce(max(version), 0) into ver from public.application_documents where application_id = a.id and kind = k;
    update public.application_documents set is_current = false, superseded_at = now() where application_id = a.id and kind = k and is_current;
    get diagnostics replaced = row_count;
  else ver := coalesce((select max(version) from public.application_documents where application_id = a.id and kind = 'OTHER'), 0); end if;
  insert into public.application_documents (application_id, kind, storage_path, file_name, mime, size_bytes, version, uploaded_by)
    values (a.id, k, p_path, nm, p_mime, p_size, ver + 1, actor) returning * into d;
  if k = 'COMPLETED_FORM' then
    first_form := a.offline_form_received_at is null;
    update public.applications set offline_form_received_at = coalesce(offline_form_received_at, now()), submitted_at = coalesce(submitted_at, now()),
        app_status = case when app_status = 'AWAITING_FORM' then 'FORM_RECEIVED' else app_status end,
        document_status = case when document_status = 'NOT_STARTED' then 'PENDING' else document_status end,
        eligibility_status = case when eligibility_status = 'NOT_STARTED' then 'PENDING' else eligibility_status end, updated_by = actor where id = a.id;
    if first_form then perform public._app_lead_submitted(a.lead_id, actor, 'Completed offline application form received'); end if;
  else
    update public.applications set document_status = case when document_status in ('NOT_STARTED','VERIFIED','REJECTED') then 'PENDING' else document_status end, updated_by = actor where id = a.id;
  end if;
  perform public._app_event(a.id, actor, case when replaced > 0 then 'DOCUMENT_REPLACED' else 'DOCUMENT_UPLOADED' end, jsonb_build_object('kind', k, 'version', d.version, 'size', p_size, 'mime', p_mime));
  perform public._audit(actor, case when replaced > 0 then 'APPLICATION_DOCUMENT_REPLACED' else 'APPLICATION_DOCUMENT_UPLOADED' end, 'application', a.id::text, jsonb_build_object('kind', k, 'version', d.version));
  return jsonb_build_object('id', d.id, 'kind', d.kind, 'version', d.version, 'replaced', replaced > 0);
end $$;

create or replace function public.crm_application_document_review(p_doc uuid, p_status text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); d public.application_documents%rowtype; a public.applications%rowtype; st text := upper(coalesce(trim(p_status), '')); rolled public.verification_status; n_cur integer; n_ok integer; n_bad integer;
begin
  if st not in ('PENDING','VERIFIED','REJECTED') then raise exception 'Unknown document status' using errcode = 'P0001'; end if;
  select * into d from public.application_documents where id = p_doc for update;
  if not found then raise exception 'Document not found' using errcode = 'P0001'; end if;
  if not d.is_current then raise exception 'This document has been replaced; review the current version' using errcode = 'P0001'; end if;
  select * into a from public.applications where id = d.application_id for update;
  update public.application_documents set status = st, status_note = left(nullif(trim(p_note), ''), 300), verified_by = case when st = 'PENDING' then null else actor end, verified_at = case when st = 'PENDING' then null else now() end where id = d.id;
  select count(*), count(*) filter (where status = 'VERIFIED'), count(*) filter (where status = 'REJECTED') into n_cur, n_ok, n_bad
    from public.application_documents where application_id = a.id and is_current and kind <> 'COMPLETED_FORM';
  rolled := case when n_bad > 0 then 'REJECTED' when n_cur > 0 and n_ok = n_cur then 'VERIFIED' else 'PENDING' end;
  update public.applications set document_status = rolled, updated_by = actor,
      app_status = case when n_bad > 0 and app_status in ('SUBMITTED','FORM_RECEIVED','UNDER_REVIEW') then 'DOCUMENTS_PENDING'
                        when rolled = 'VERIFIED' and app_status = 'DOCUMENTS_PENDING' then 'UNDER_REVIEW' else app_status end
    where id = a.id;
  perform public._app_event(a.id, actor, 'DOCUMENT_' || st, jsonb_build_object('kind', d.kind, 'version', d.version));
  perform public._audit(actor, 'APPLICATION_DOCUMENT_' || st, 'application', a.id::text, jsonb_build_object('kind', d.kind));
  return jsonb_build_object('document_status', rolled);
end $$;

-- ───────────────────────── administrator review ─────────────────────────
create or replace function public.crm_application_review(p_app uuid, p_action text, p_fields jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); a public.applications%rowtype; l public.leads%rowtype; act text := upper(coalesce(trim(p_action), '')); f jsonb := coalesce(p_fields, '{}'::jsonb);
        el public.verification_status; fee public.verification_status; doc public.verification_status; newst text; submitted boolean;
begin
  select * into a from public.applications where id = p_app for update;
  if not found or a.app_status is null then raise exception 'Application not found' using errcode = 'P0001'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found then raise exception 'Application not found' using errcode = 'P0001'; end if;
  if act not in ('UPDATE','UNDER_REVIEW','DOCUMENTS_PENDING','APPROVE','REJECT','WITHDRAW') then raise exception 'Unknown review action' using errcode = 'P0001'; end if;
  submitted := a.app_status in ('SUBMITTED','FORM_RECEIVED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED');
  if act <> 'WITHDRAW' and act <> 'UPDATE' and not submitted then raise exception 'Only a submitted application (or a received offline form) can be reviewed' using errcode = 'P0001'; end if;
  if a.app_status = 'WITHDRAWN' then raise exception 'This application was withdrawn' using errcode = 'P0001'; end if;
  el := coalesce((f ->> 'eligibility_status')::public.verification_status, a.eligibility_status);
  fee := coalesce((f ->> 'fee_status')::public.verification_status, a.fee_status);
  doc := coalesce((f ->> 'document_status')::public.verification_status, a.document_status);
  if act = 'APPROVE' and (doc <> 'VERIFIED' or el <> 'VERIFIED') then raise exception 'Verify the documents and the eligibility before approving the application' using errcode = 'P0001'; end if;
  newst := case act when 'UNDER_REVIEW' then 'UNDER_REVIEW' when 'DOCUMENTS_PENDING' then 'DOCUMENTS_PENDING' when 'APPROVE' then 'APPROVED' when 'REJECT' then 'REJECTED' when 'WITHDRAW' then 'WITHDRAWN' else a.app_status end;
  update public.applications set app_status = newst, eligibility_status = el, fee_status = fee, document_status = doc,
      payment_reference = case when f ? 'payment_reference' then left(nullif(trim(f ->> 'payment_reference'), ''), 80) else payment_reference end,
      review_remarks = case when f ? 'remarks' then left(nullif(trim(f ->> 'remarks'), ''), 300) else review_remarks end,
      reviewed_by = actor, reviewed_at = now(), updated_by = actor where id = a.id returning * into a;
  perform public._app_event(a.id, actor, 'REVIEW_' || act, jsonb_build_object('status', newst, 'eligibility', el, 'documents', doc, 'fee', fee));
  perform public._audit(actor, 'APPLICATION_' || act, 'application', a.id::text, jsonb_build_object('status', newst, 'reference', a.reference_number));
  perform public._log_activity(a.lead_id, actor, 'APPLICATION_REVIEWED', 'Application ' || a.reference_number || ' marked ' || lower(replace(newst, '_', ' ')), jsonb_build_object('status', newst));
  if l.assigned_to is not null and act in ('APPROVE','REJECT','DOCUMENTS_PENDING') then
    perform public._notify(l.assigned_to, 'APPLICATION_' || act, 'Application ' || lower(replace(newst, '_', ' ')), l.full_name || ' (' || a.reference_number || ')', l.id, '/counsellor/applications/' || a.id);
  end if;
  update public.leads set version = version + 1 where id = a.lead_id;                      -- approval NEVER changes the lead stage or confirms an admission
  return jsonb_build_object('id', a.id, 'status', newst);
end $$;

create or replace function public.crm_application_set_snapshot(p_app uuid, p_path text) returns void
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; l public.leads%rowtype;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  if a.submitted_data is null then raise exception 'Only a submitted application has a PDF snapshot' using errcode = 'P0001'; end if;
  if a.pdf_snapshot_path is not null then return; end if;                                  -- the first snapshot is the official one
  if left(p_path, length(p_app::text) + 1) <> p_app::text || '/' or p_path ~ '\.\.' then raise exception 'Invalid storage path' using errcode = 'P0001'; end if;
  update public.applications set pdf_snapshot_path = p_path, pdf_snapshot_at = now() where id = a.id;
  perform public._app_event(a.id, actor, 'PDF_SNAPSHOT_CREATED', '{}'::jsonb);
end $$;

create or replace function public.crm_application_note_event(p_app uuid, p_event text) returns void
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; l public.leads%rowtype;
begin
  if p_event not in ('BLANK_DOWNLOADED','PREFILLED_DOWNLOADED','PDF_DOWNLOADED','DOCUMENT_DOWNLOADED') then raise exception 'Unknown event' using errcode = 'P0001'; end if;
  select * into a from public.applications where id = p_app;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  perform public._app_event(a.id, actor, p_event, '{}'::jsonb);          -- history only: a download is never an application, submission or statistic
end $$;

-- ───────────────────────── statistics (counsellors see only their own leads) ─────────────────────────
create or replace function public.crm_application_stats(p_scope text default 'PRODUCTION') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); r jsonb;
begin
  select jsonb_build_object(
    'total_submitted', count(*) filter (where a.submitted_at is not null or a.app_status in ('SUBMITTED','FORM_RECEIVED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED')),
    'online_submitted', count(*) filter (where a.method = 'ONLINE' and a.app_status in ('SUBMITTED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED')),
    'offline_received', count(*) filter (where a.method = 'OFFLINE' and a.app_status in ('FORM_RECEIVED','DOCUMENTS_PENDING','UNDER_REVIEW','APPROVED','REJECTED')),
    'drafts', count(*) filter (where a.app_status = 'DRAFT'),
    'awaiting_offline', count(*) filter (where a.app_status = 'AWAITING_FORM'),
    'under_review', count(*) filter (where a.app_status = 'UNDER_REVIEW'),
    'documents_pending', count(*) filter (where a.app_status = 'DOCUMENTS_PENDING'),
    'approved', count(*) filter (where a.app_status = 'APPROVED'),
    'rejected', count(*) filter (where a.app_status = 'REJECTED')) into r
  from public.applications a join public.leads l on l.id = a.lead_id
  where l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and (adm or l.assigned_to = actor)
    and (a.app_status is not null or a.submitted_at is not null);
  return r;
end $$;

-- ───────────────────────── compatibility report ─────────────────────────
create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  m13 constant text := '0013_fix_scoped_dashboard_functions.sql'; m14 constant text := '0014_import_batch_management.sql'; m15 constant text := '0015_test_scope_and_import_cleanup_consistency.sql'; m16 constant text := '0016_unrestricted_lead_distribution.sql'; m17 constant text := '0017_manual_and_bulk_lead_deletion.sql'; m18 constant text := '0018_fix_manual_lead_deletion.sql'; m19 constant text := '0019_online_offline_application_management.sql';
  req_fn text[][] := array[
    ['crm_dashboard_stats','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text', m13],
    ['crm_chart_data','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text', m13],
    ['crm_source_analytics','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text', m13],
    ['crm_campaign_performance','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text', m13],
    ['crm_team_performance','p_from timestamp with time zone, p_to timestamp with time zone, p_scope text', m13],
    ['crm_dashboard_stats','p_from timestamp with time zone, p_to timestamp with time zone', m13],
    ['crm_chart_data','p_from timestamp with time zone, p_to timestamp with time zone', m13],
    ['crm_team_performance','p_from timestamp with time zone, p_to timestamp with time zone', m13],
    ['crm_assignment_audit','', m13],
    ['crm_test_cleanup_preview','p_batch uuid', m13],
    ['crm_test_cleanup_execute','p_batch uuid, p_phrase text, p_expected integer', m13],
    ['crm_set_batch_test_flag','p_batch uuid, p_is_test boolean', m13],
    ['crm_import_configure','p_batch uuid, p jsonb', m13],
    ['crm_import_process_chunk','p_batch uuid, p_limit integer', m13],
    ['crm_nav_counts','', m13], ['crm_schema_compat','', m13],
    ['crm_import_batches_overview','', m14],
    ['crm_import_cleanup_preview','p_batches uuid[]', m14],
    ['crm_import_cleanup_execute','p_batches uuid[], p_phrase text, p_expected_leads integer, p_expected_repeats integer', m14],
    ['crm_nav_counts','p_scope text', m15], ['crm_team_snapshot','', m15], ['crm_team_snapshot','p_scope text', m15],
    ['crm_distribute_unassigned_preview','p_scope text', m16], ['crm_distribute_unassigned_chunk','p_lead_ids uuid[], p_counsellors uuid[], p_offset integer', m16],
    ['crm_lead_delete_preview','p_lead_ids uuid[], p_scope text', m17], ['crm_lead_delete_execute','p_lead_ids uuid[], p_scope text, p_phrase text, p_confirm_activity boolean, p_reason text', m17],
    ['crm_application_create','p_lead uuid, p_method text, p_data jsonb', m19],
    ['crm_application_save','p_app uuid, p_data jsonb, p_completion integer, p_expected_version integer', m19],
    ['crm_application_submit','p_app uuid, p_completion integer', m19],
    ['crm_application_register_document','p_app uuid, p_kind text, p_path text, p_name text, p_mime text, p_size integer', m19],
    ['crm_application_document_review','p_doc uuid, p_status text, p_note text', m19],
    ['crm_application_review','p_app uuid, p_action text, p_fields jsonb', m19],
    ['crm_application_set_snapshot','p_app uuid, p_path text', m19],
    ['crm_application_note_event','p_app uuid, p_event text', m19],
    ['crm_application_stats','p_scope text', m19]];
  req_col text[][] := array[['import_batches','is_test',m13],['import_batches','override_capacity',m13],['import_batches','test_cleaned_at',m13],
    ['import_batches','test_cleaned_by',m13],['import_batches','test_cleanup_summary',m13],['leads','is_synthetic',m13],['leads','import_batch_id',m13],
    ['applications','app_status',m19],['applications','method',m19],['applications','form_data',m19],['applications','submitted_data',m19],['applications','pdf_snapshot_path',m19],['application_documents','storage_path',m19],['application_history','event',m19],
    ['import_batches','cleanup_status',m14],['import_batches','cleaned_at',m14],['import_batches','cleaned_by',m14],['import_batches','cleanup_summary',m14]];
  missing jsonb := '[]'; i int; oid_ oid;
begin
  perform public._require_admin();
  for i in 1 .. array_length(req_fn, 1) loop
    select p.oid into oid_ from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = req_fn[i][1]
      and pg_get_function_identity_arguments(p.oid) = req_fn[i][2];
    if oid_ is null then
      missing := missing || jsonb_build_object('kind', 'function', 'name', req_fn[i][1], 'expected_arguments', req_fn[i][2], 'problem', 'missing or different argument names/types', 'migration', req_fn[i][3]);
    else
      if not has_function_privilege('authenticated', oid_, 'execute') then missing := missing || jsonb_build_object('kind', 'permission', 'name', req_fn[i][1], 'problem', 'authenticated cannot execute', 'migration', req_fn[i][3]); end if;
      if has_function_privilege('anon', oid_, 'execute') then missing := missing || jsonb_build_object('kind', 'permission', 'name', req_fn[i][1], 'problem', 'anon can execute (must not)', 'migration', req_fn[i][3]); end if;
    end if;
  end loop;
  for i in 1 .. array_length(req_col, 1) loop
    if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = req_col[i][1] and column_name = req_col[i][2]) then
      missing := missing || jsonb_build_object('kind', 'column', 'name', req_col[i][1] || '.' || req_col[i][2], 'problem', 'missing', 'migration', req_col[i][3]);
    end if;
  end loop;
  if not exists (select 1 from pg_trigger where tgname = 'trg_block_test_outbound' and not tgisinternal) then
    missing := missing || jsonb_build_object('kind', 'trigger', 'name', 'trg_block_test_outbound', 'problem', 'missing', 'migration', m13);
  end if;
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', m13, 'latest_migration', m19, 'missing', missing, 'checked_at', now());
end $$;

-- ───────────────────────── grants ─────────────────────────
revoke execute on function public._next_application_no(), public._app_event(uuid, uuid, text, jsonb), public._app_lead_submitted(uuid, uuid, text), public._applications_guard(),
  public.crm_application_create(uuid, text, jsonb), public.crm_application_save(uuid, jsonb, integer, integer), public.crm_application_submit(uuid, integer),
  public.crm_application_register_document(uuid, text, text, text, text, integer), public.crm_application_document_review(uuid, text, text),
  public.crm_application_review(uuid, text, jsonb), public.crm_application_set_snapshot(uuid, text), public.crm_application_note_event(uuid, text),
  public.crm_application_stats(text), public.crm_schema_compat() from public, anon, authenticated, service_role;
grant execute on function public.crm_application_create(uuid, text, jsonb), public.crm_application_save(uuid, jsonb, integer, integer), public.crm_application_submit(uuid, integer),
  public.crm_application_register_document(uuid, text, text, text, text, integer), public.crm_application_document_review(uuid, text, text),
  public.crm_application_review(uuid, text, jsonb), public.crm_application_set_snapshot(uuid, text), public.crm_application_note_event(uuid, text),
  public.crm_application_stats(text), public.crm_schema_compat() to authenticated;

notify pgrst, 'reload schema';
