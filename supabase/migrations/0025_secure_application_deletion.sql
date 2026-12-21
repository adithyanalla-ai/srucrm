-- 0025 — secure application deletion / cancellation and a permanent Lead ID.
-- Additive and re-runnable. Does not modify any applied migration, drop any table, or touch any existing application, lead or student record.
--
--   * Draft / unused offline applications can be DELETED (administrators: any; counsellors: only their own, on a lead currently assigned to them).
--   * Submitted / received / under-review / approved / rejected applications are never deleted: an administrator CANCELS them (status WITHDRAWN, reason mandatory,
--     documents, snapshot and history kept).
--   * Applications with a recorded / pending / verified payment, or any admission record, are PROTECTED: neither action is possible, for anyone.
--   * The student lead is never deleted; its stage is recalculated from real workflow history (not reset to New Lead); milestones (first contacted, submitted ...) are kept.
--   * Every deletion is written to the append-only administrator register `application_deletions` and to `audit_logs`; the application NUMBER is never reused.
--   * Files of a deleted draft are queued in `storage_cleanup_queue` in the SAME transaction, so a failed storage call can never orphan a file: the queue is retried.
--   * The Lead ID (`leads.lead_code`) is database-generated and now immutable.

-- ───────────────────────── 1. Lead ID is permanent ─────────────────────────
create or replace function public._lead_code_guard() returns trigger language plpgsql as $$
begin
  if new.lead_code is distinct from old.lead_code then raise exception 'The Lead ID is permanent and cannot be changed' using errcode = 'P0001'; end if;
  return new;
end $$;
drop trigger if exists trg_leads_code_guard on public.leads;
create trigger trg_leads_code_guard before update on public.leads for each row execute function public._lead_code_guard();

-- ───────────────────────── 2. cancellation columns + guard ─────────────────────────
alter table public.applications
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by uuid references public.user_profiles(id) on delete set null,
  add column if not exists cancellation_reason text;

-- An application can only become WITHDRAWN through crm_application_cancel (mandatory reason, protection rules, audit).
create or replace function public._applications_cancel_guard() returns trigger language plpgsql as $$
begin
  if new.app_status = 'WITHDRAWN' and old.app_status is distinct from 'WITHDRAWN' and coalesce(current_setting('app.application_cancel', true), '') <> 'on' then
    raise exception 'Use Cancel application so that a reason is recorded and protected records are respected' using errcode = 'P0001'; end if;
  return new;
end $$;
drop trigger if exists trg_applications_cancel_guard on public.applications;
create trigger trg_applications_cancel_guard before update on public.applications for each row execute function public._applications_cancel_guard();

-- ───────────────────────── 3. administrator register of deleted applications ─────────────────────────
create table if not exists public.application_deletions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null,
  reference_number text,
  lead_id uuid,
  lead_code text,
  student_name text,
  programme text,
  method text,
  status_at_deletion text,
  completion_pct integer,
  counsellor_id uuid,
  counsellor_name text,
  created_by uuid,
  deleted_by uuid references public.user_profiles(id) on delete set null,
  deleted_by_name text,
  reason text,
  document_count integer not null default 0,
  documents jsonb not null default '[]'::jsonb,
  history jsonb not null default '[]'::jsonb,
  lead_stage_before text,
  lead_stage_after text,
  is_test boolean not null default false,
  deleted_at timestamptz not null default now()
);
create index if not exists application_deletions_recent_idx on public.application_deletions (deleted_at desc);
create index if not exists application_deletions_lead_idx on public.application_deletions (lead_code);
drop trigger if exists trg_application_deletions_immutable on public.application_deletions;
create trigger trg_application_deletions_immutable before update or delete on public.application_deletions for each row execute function public.block_mutation();
alter table public.application_deletions enable row level security;
drop policy if exists application_deletions_admin_read on public.application_deletions;
create policy application_deletions_admin_read on public.application_deletions for select to authenticated using (public.is_admin());
revoke all on public.application_deletions from public, anon, authenticated;
grant select on public.application_deletions to authenticated;

-- ───────────────────────── 4. storage clean-up queue (no orphaned files) ─────────────────────────
create table if not exists public.storage_cleanup_queue (
  id uuid primary key default gen_random_uuid(),
  bucket text not null default 'application-documents',
  path text not null unique,
  application_ref text,
  queued_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  attempts integer not null default 0,
  last_error text,
  completed_at timestamptz
);
create index if not exists storage_cleanup_pending_idx on public.storage_cleanup_queue (next_attempt_at) where completed_at is null;
alter table public.storage_cleanup_queue enable row level security;
revoke all on public.storage_cleanup_queue from public, anon, authenticated;

create or replace function public.crm_storage_cleanup_claim(p_limit integer default 50) returns table (id uuid, bucket text, path text)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with c as (select q.id from public.storage_cleanup_queue q where q.completed_at is null and q.attempts < 30 and q.next_attempt_at <= now()
             order by q.next_attempt_at limit greatest(1, least(coalesce(p_limit, 50), 200)) for update skip locked)
  update public.storage_cleanup_queue q set attempts = q.attempts + 1, next_attempt_at = now() + interval '15 minutes' * least(q.attempts + 1, 16)
    from c where q.id = c.id returning q.id, q.bucket, q.path;
end $$;
create or replace function public.crm_storage_cleanup_done(p_ids uuid[]) returns void
language sql security definer set search_path = public as $$ update public.storage_cleanup_queue set completed_at = now(), last_error = null where id = any (coalesce(p_ids, '{}')) $$;
create or replace function public.crm_storage_cleanup_fail(p_id uuid, p_error text) returns void
language sql security definer set search_path = public as $$ update public.storage_cleanup_queue set last_error = left(regexp_replace(coalesce(p_error, 'error'), '[^A-Za-z0-9 _.:-]', '', 'g'), 120) where id = p_id and completed_at is null $$;

-- ───────────────────────── 5. stage recalculation from real history ─────────────────────────
-- Only a stage that the application itself produced (Application started / submitted) is rolled back; any other stage (including closed ones) is left exactly as it is.
create or replace function public._lead_stage_without_application(p_lead uuid, p_exclude uuid) returns public.lead_stage
language plpgsql stable security definer set search_path = public as $$
declare l public.leads%rowtype; t public.lead_stage;
begin
  select * into l from public.leads where id = p_lead;
  if not found then return null; end if;
  if public._is_closed(l.stage) or public._stage_rank(l.stage) not in (6, 7) then return l.stage; end if;
  if exists (select 1 from public.applications a where a.lead_id = p_lead and a.id <> p_exclude and coalesce(a.app_status, '') <> 'WITHDRAWN' and (a.app_status is not null or a.submitted_at is not null)) then return l.stage; end if;
  select h.previous_stage into t from public.lead_status_history h
    where h.lead_id = p_lead and h.new_stage in ('APPLICATION_STARTED', 'APPLICATION_SUBMITTED') and h.previous_stage is not null
      and public._stage_rank(h.previous_stage) between 0 and 5 order by h.created_at asc limit 1;
  if t is null then
    select h.new_stage into t from public.lead_status_history h where h.lead_id = p_lead and public._stage_rank(h.new_stage) between 0 and 5 order by h.created_at desc limit 1;
  end if;
  if t is null then
    t := case when l.first_qualified_at is not null then 'QUALIFIED' when l.first_interested_at is not null then 'INTERESTED' when l.first_contacted_at is not null then 'CONTACTED' else 'NEW_LEAD' end;
  end if;
  return t;
end $$;

create or replace function public._application_release_lead(p_app uuid, p_actor uuid, p_lead uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.leads%rowtype; t public.lead_stage; has_active boolean;
begin
  select * into l from public.leads where id = p_lead for update;
  if not found then return jsonb_build_object('stage_before', null, 'stage_after', null); end if;
  t := public._lead_stage_without_application(p_lead, p_app);
  has_active := exists (select 1 from public.applications a where a.lead_id = p_lead and a.id <> p_app and coalesce(a.app_status, '') <> 'WITHDRAWN' and (a.app_status is not null or a.submitted_at is not null));
  if t is distinct from l.stage then
    insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by, note, reason) values (p_lead, l.stage, t, p_actor, p_note, 'APPLICATION_REMOVED');
  end if;
  -- the lead's milestones (first contacted / interested / qualified / application submitted / confirmed) are history and are deliberately NOT cleared
  update public.leads set stage = t, application_status = case when has_active then application_status else 'NOT_STARTED' end, version = version + 1 where id = p_lead;
  return jsonb_build_object('stage_before', l.stage, 'stage_after', t);
end $$;

-- ───────────────────────── 6. one assessment used by preview and by both actions ─────────────────────────
create or replace function public._application_assess(p_app uuid, p_actor uuid, p_admin boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a public.applications%rowtype; l public.leads%rowtype; st text; submitted boolean; reasons text[]; docs jsonb; ndocs integer; nver integer; verdict text; can boolean := false; block text; conseq text[];
        stage_after public.lead_stage; cname text; mine boolean;
begin
  select * into a from public.applications where id = p_app;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found or (not p_admin and l.assigned_to is distinct from p_actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  st := coalesce(a.app_status, case when a.submitted_at is not null then 'SUBMITTED' else 'TRACKED' end);
  submitted := a.submitted_at is not null or a.submitted_data is not null or a.pdf_snapshot_path is not null
               or st in ('SUBMITTED', 'FORM_RECEIVED', 'DOCUMENTS_PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED');
  reasons := array_remove(array[
    case when a.fee_status <> 'NOT_STARTED' or a.payment_reference is not null then 'a payment or fee verification is recorded, pending or verified on this application' end,
    case when exists (select 1 from public.admissions ad where ad.lead_id = l.id) or l.admission_confirmed_at is not null or l.stage in ('ADMISSION_PROCESSING', 'ADMISSION_CONFIRMED')
         then 'the student has an admission record (confirmed, processing or issued)' end], null);
  select coalesce(jsonb_agg(jsonb_build_object('kind', d.kind, 'file_name', d.file_name, 'status', d.status, 'version', d.version, 'is_current', d.is_current) order by d.uploaded_at), '[]'::jsonb),
         count(*), count(*) filter (where d.status = 'VERIFIED') into docs, ndocs, nver from public.application_documents d where d.application_id = a.id;
  select full_name into cname from public.user_profiles where id = coalesce(l.assigned_to, a.assigned_counsellor);
  verdict := case when st = 'WITHDRAWN' then 'CANCELLED' when cardinality(reasons) > 0 then 'PROTECTED' when submitted then 'CANCEL' else 'DELETE' end;
  mine := a.created_by is null or a.created_by = p_actor;
  if verdict = 'DELETE' then
    if p_admin then can := true;
    elsif not mine then block := 'You can delete only applications you created. Ask an administrator.';
    elsif st = 'AWAITING_FORM' and (ndocs > 0 or a.offline_form_received_at is not null) then block := 'This offline application already has documents or a received form. Ask an administrator.';
    elsif nver > 0 then block := 'This draft has administrator-verified documents. Ask an administrator.';
    else can := true; end if;
  elsif verdict = 'CANCEL' then
    if p_admin then can := true; else block := 'A submitted application can only be cancelled by an administrator.'; end if;
  elsif verdict = 'PROTECTED' then block := 'This application is protected because ' || array_to_string(reasons, ' and ') || '.';
  else block := 'This application has already been cancelled.'; end if;
  stage_after := public._lead_stage_without_application(l.id, a.id);
  conseq := case verdict
    when 'DELETE' then array['The application and its form data are permanently deleted.',
        case when ndocs > 0 then ndocs || ' uploaded file(s) belonging only to this application are permanently removed.' else 'No files are attached.' end,
        'The student lead, enquiry, call, follow-up, message, source and consent history are NOT affected.',
        'The application number ' || coalesce(a.reference_number, '(none)') || ' is retired and never reused.',
        case when stage_after is distinct from l.stage then 'The lead stage returns from ' || lower(replace(l.stage::text, '_', ' ')) || ' to ' || lower(replace(stage_after::text, '_', ' ')) || ' (from its workflow history).' else 'The lead stage stays ' || lower(replace(l.stage::text, '_', ' ')) || '.' end]
    when 'CANCEL' then array['The application is marked Cancelled. The submitted form, PDF snapshot, documents and history are kept for the record.',
        'It no longer counts as an active application, and it cannot be edited or submitted again.',
        'The student lead and all its history are NOT affected; the original submission remains a historical milestone.',
        case when stage_after is distinct from l.stage then 'The lead stage returns from ' || lower(replace(l.stage::text, '_', ' ')) || ' to ' || lower(replace(stage_after::text, '_', ' ')) || ' (from its workflow history).' else 'The lead stage stays ' || lower(replace(l.stage::text, '_', ' ')) || '.' end]
    else array[]::text[] end;
  return jsonb_build_object('application_id', a.id, 'lead_id', l.id, 'lead_code', l.lead_code, 'reference_number', a.reference_number, 'student_name', l.full_name,
    'status', st, 'method', a.method, 'programme', a.programme, 'counsellor_id', coalesce(l.assigned_to, a.assigned_counsellor), 'counsellor_name', cname,
    'documents', docs, 'document_count', ndocs, 'verified_documents', nver, 'verdict', verdict, 'protection_reasons', to_jsonb(reasons), 'can_act', can, 'block_reason', block,
    'reason_required', verdict = 'CANCEL', 'consequences', to_jsonb(conseq), 'lead_stage', l.stage, 'lead_stage_after', stage_after, 'is_test', l.is_synthetic);
end $$;

create or replace function public.crm_application_delete_preview(p_app uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin return public._application_assess(p_app, public._require_active(), public.is_admin()); end $$;

-- ───────────────────────── 7. delete (unsubmitted only) ─────────────────────────
create or replace function public.crm_application_delete(p_app uuid, p_reason text, p_expected_reference text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; v jsonb; rsn text := left(nullif(trim(coalesce(p_reason, '')), ''), 300);
        hist jsonb; rel jsonb; paths text[]; me text; l public.leads%rowtype;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  v := public._application_assess(p_app, actor, adm);
  if v ->> 'verdict' = 'CANCEL' then raise exception 'A submitted application cannot be deleted. Cancel it instead (administrator only).' using errcode = 'P0001'; end if;
  if v ->> 'verdict' <> 'DELETE' or not (v ->> 'can_act')::boolean then raise exception '%', coalesce(v ->> 'block_reason', 'This application cannot be deleted') using errcode = 'P0001'; end if;
  if coalesce(p_expected_reference, '') is distinct from coalesce(a.reference_number, '') then raise exception 'The confirmation does not match this application. Reload and try again.' using errcode = 'P0001'; end if;
  select * into l from public.leads where id = a.lead_id;
  select full_name into me from public.user_profiles where id = actor;
  select coalesce(jsonb_agg(jsonb_build_object('event', h.event, 'at', h.created_at, 'actor', h.actor_id) order by h.created_at), '[]'::jsonb) into hist
    from (select * from public.application_history where application_id = a.id order by created_at desc limit 200) h;
  select coalesce(array_agg(d.storage_path), '{}') into paths from public.application_documents d where d.application_id = a.id;
  if a.pdf_snapshot_path is not null then paths := paths || a.pdf_snapshot_path; end if;
  insert into public.application_deletions (application_id, reference_number, lead_id, lead_code, student_name, programme, method, status_at_deletion, completion_pct, counsellor_id, counsellor_name,
      created_by, deleted_by, deleted_by_name, reason, document_count, documents, history, lead_stage_before, lead_stage_after, is_test)
    values (a.id, a.reference_number, l.id, l.lead_code, l.full_name, a.programme, a.method, v ->> 'status', a.completion_pct, nullif(v ->> 'counsellor_id', '')::uuid, v ->> 'counsellor_name',
      a.created_by, actor, me, rsn, (v ->> 'document_count')::integer, v -> 'documents', hist, l.stage::text, v ->> 'lead_stage_after', l.is_synthetic);
  if cardinality(paths) > 0 then
    insert into public.storage_cleanup_queue (path, application_ref) select p, a.reference_number from unnest(paths) p on conflict (path) do nothing;
  end if;
  perform set_config('app.maintenance', 'on', true);                                   -- the cascade removes this application's own append-only history; the register above keeps a copy
  delete from public.applications where id = a.id;
  perform set_config('app.maintenance', '', true);
  rel := public._application_release_lead(a.id, actor, l.id, 'Application ' || coalesce(a.reference_number, '') || ' deleted; stage restored from workflow history');
  perform public._audit(actor, 'APPLICATION_DELETED', 'application', a.id::text, jsonb_build_object('reference', a.reference_number, 'lead_code', l.lead_code, 'status', v ->> 'status',
    'method', a.method, 'documents', (v ->> 'document_count')::integer, 'reason', rsn, 'owner_created', a.created_by = actor, 'stage_before', rel ->> 'stage_before', 'stage_after', rel ->> 'stage_after'));
  perform public._log_activity(l.id, actor, 'APPLICATION_DELETED', 'Application ' || coalesce(a.reference_number, '') || ' (' || lower(replace(v ->> 'status', '_', ' ')) || ') deleted', jsonb_build_object('reference', a.reference_number));
  if l.assigned_to is not null and l.assigned_to <> actor then
    perform public._notify(l.assigned_to, 'APPLICATION_DELETED', 'Application deleted', l.full_name || ' (' || l.lead_code || ') — ' || coalesce(a.reference_number, 'application'), l.id, '/counsellor/leads/' || l.id);
  end if;
  return jsonb_build_object('action', 'DELETED', 'reference_number', a.reference_number, 'lead_id', l.id, 'lead_code', l.lead_code, 'stage_before', rel ->> 'stage_before', 'stage_after', rel ->> 'stage_after', 'files_queued', cardinality(paths));
end $$;

-- ───────────────────────── 8. cancel (submitted; administrator only, reason mandatory) ─────────────────────────
create or replace function public.crm_application_cancel(p_app uuid, p_reason text, p_expected_reference text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); a public.applications%rowtype; v jsonb; rsn text := nullif(trim(coalesce(p_reason, '')), ''); rel jsonb; l public.leads%rowtype; prev text;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found' using errcode = 'P0001'; end if;
  v := public._application_assess(p_app, actor, true);
  if v ->> 'verdict' = 'DELETE' then raise exception 'This application was never submitted. Delete it instead.' using errcode = 'P0001'; end if;
  if v ->> 'verdict' <> 'CANCEL' then raise exception '%', coalesce(v ->> 'block_reason', 'This application cannot be cancelled') using errcode = 'P0001'; end if;
  if coalesce(p_expected_reference, '') is distinct from coalesce(a.reference_number, '') then raise exception 'The confirmation does not match this application. Reload and try again.' using errcode = 'P0001'; end if;
  if rsn is null or length(rsn) < 10 then raise exception 'A reason of at least 10 characters is required to cancel a submitted application' using errcode = 'P0001'; end if;
  if length(rsn) > 300 then raise exception 'The reason is limited to 300 characters' using errcode = 'P0001'; end if;
  select * into l from public.leads where id = a.lead_id;
  prev := a.app_status;
  perform set_config('app.application_cancel', 'on', true);
  update public.applications set app_status = 'WITHDRAWN', cancelled_at = now(), cancelled_by = actor, cancellation_reason = rsn, updated_by = actor where id = a.id;
  perform set_config('app.application_cancel', '', true);
  rel := public._application_release_lead(a.id, actor, l.id, 'Application ' || coalesce(a.reference_number, '') || ' cancelled; stage restored from workflow history');
  perform public._app_event(a.id, actor, 'CANCELLED', jsonb_build_object('previous_status', prev, 'reason', rsn));
  perform public._audit(actor, 'APPLICATION_CANCELLED', 'application', a.id::text, jsonb_build_object('reference', a.reference_number, 'lead_code', l.lead_code, 'previous_status', prev, 'reason', rsn,
    'stage_before', rel ->> 'stage_before', 'stage_after', rel ->> 'stage_after'));
  perform public._log_activity(l.id, actor, 'APPLICATION_CANCELLED', 'Application ' || coalesce(a.reference_number, '') || ' cancelled by an administrator', jsonb_build_object('reference', a.reference_number));
  if l.assigned_to is not null then
    perform public._notify(l.assigned_to, 'APPLICATION_CANCELLED', 'Application cancelled', l.full_name || ' (' || l.lead_code || ') — ' || coalesce(a.reference_number, 'application'), l.id, '/counsellor/applications/' || a.id);
  end if;
  return jsonb_build_object('action', 'CANCELLED', 'id', a.id, 'reference_number', a.reference_number, 'lead_id', l.id, 'lead_code', l.lead_code, 'stage_before', rel ->> 'stage_before', 'stage_after', rel ->> 'stage_after');
end $$;

-- ───────────────────────── 9. statistics: add the cancelled count ─────────────────────────
create or replace function public.crm_application_stats(p_scope text default 'PRODUCTION') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); r jsonb;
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
  return r;
end $$;

-- ───────────────────────── 10. privileges ─────────────────────────
revoke all on function public._lead_code_guard(), public._applications_cancel_guard(), public._lead_stage_without_application(uuid, uuid), public._application_release_lead(uuid, uuid, uuid, text),
  public._application_assess(uuid, uuid, boolean), public.crm_application_delete_preview(uuid), public.crm_application_delete(uuid, text, text), public.crm_application_cancel(uuid, text, text),
  public.crm_storage_cleanup_claim(integer), public.crm_storage_cleanup_done(uuid[]), public.crm_storage_cleanup_fail(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.crm_application_delete_preview(uuid), public.crm_application_delete(uuid, text, text), public.crm_application_cancel(uuid, text, text) to authenticated;
grant execute on function public.crm_storage_cleanup_claim(integer), public.crm_storage_cleanup_done(uuid[]), public.crm_storage_cleanup_fail(uuid, text) to service_role;
revoke all on function public.crm_application_stats(text) from public, anon;
grant execute on function public.crm_application_stats(text) to authenticated;

notify pgrst, 'reload schema';
