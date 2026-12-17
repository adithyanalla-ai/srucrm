-- 0020 — method-first application creation and direct new-student registration.
-- Additive and idempotent. Changes no existing row and no existing function signature.
--   * crm_application_start_new(): creates (or matches) the student lead AND the application in ONE transaction, for administrators and counsellors.
--       - duplicate detection reuses the existing student-identity rules (same mobile/email AND an alike name, same admission year, same Production/Test scope)
--       - a matching student is NEVER silently duplicated or merged: the caller receives the matches (only those they may access) and chooses
--       - a shared mobile with a different name is not merged (parent's phone / siblings) — the existing review flag is raised instead
--       - counsellors own the lead they create (audited in lead_assignments); administrators choose a counsellor, automatic distribution or leave it unassigned
--       - nothing is created until this function is called (opening the form creates no lead and no application)
--   * crm_schema_compat() may also be run by a database administrator in the Supabase SQL Editor (no app login), so verify scripts work there; app callers still need an administrator account.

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

  app := public.crm_application_create(lid, m, coalesce(p_data, '{}'::jsonb) || jsonb_build_object('full_name', nm, 'mobile', right(mob, 10)));
  perform public._audit(actor, 'APPLICATION_STUDENT_REGISTERED', 'lead', lid::text, jsonb_build_object('method', m, 'is_test', test));
  return jsonb_build_object('created', true, 'duplicate', false, 'lead_id', lid, 'lead_code', r ->> 'lead_code', 'application', app);
end $$;

-- A stale draft save used to raise SQLSTATE 40001. PostgREST treats 40001 as a serialization failure and RETRIES it, so the request never answered and the
-- form showed "Saving…" forever. The same conflict is now an ordinary, immediate error (P0001) with the same 'version_conflict' message the app already recognises.
create or replace function public.crm_application_save(p_app uuid, p_data jsonb, p_completion integer default null, p_expected_version integer default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); a public.applications%rowtype; l public.leads%rowtype; merged jsonb;
begin
  select * into a from public.applications where id = p_app for update;
  if not found then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  select * into l from public.leads where id = a.lead_id and deleted_at is null;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Application not found or access denied' using errcode = '42501'; end if;
  if a.method is distinct from 'ONLINE' or a.app_status is distinct from 'DRAFT' then raise exception 'Only a draft online application can be edited' using errcode = 'P0001'; end if;
  if p_expected_version is not null and p_expected_version <> a.data_version then raise exception 'version_conflict: this application was saved elsewhere; the latest version is %', a.data_version using errcode = 'P0001'; end if;
  merged := coalesce(a.form_data, '{}'::jsonb) || coalesce(jsonb_strip_nulls(p_data), '{}'::jsonb);
  if octet_length(merged::text) > 40000 then raise exception 'Application data is too large' using errcode = 'P0001'; end if;
  update public.applications set form_data = merged, data_version = data_version + 1, completion_pct = least(100, greatest(0, coalesce(p_completion, completion_pct))), updated_by = actor
    where id = a.id returning * into a;
  perform public._app_event(a.id, actor, 'DRAFT_SAVED', jsonb_build_object('completion', a.completion_pct));
  return jsonb_build_object('id', a.id, 'data_version', a.data_version, 'completion_pct', a.completion_pct);
end $$;

-- Submitting failed with "malformed array literal" whenever the application completed an EMPTY lead field (email, state, district, programme, alternate mobile):
-- `text[] || 'literal'` is read as an array literal. This is exactly the case for a student registered together with their application. Fixed with array_append.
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
  if length(digits) = 10 and coalesce(l.alternate_mobile, '') = '' then update public.leads set alternate_mobile = '+91' || digits where id = l.id; filled := array_append(filled, 'alternate_mobile'::text); end if;
  if coalesce(l.email, '') = '' and coalesce(fd ->> 'email', '') <> '' then update public.leads set email = lower(fd ->> 'email') where id = l.id; filled := array_append(filled, 'email'::text); end if;
  if coalesce(l.state, '') = '' and coalesce(fd ->> 'state', '') <> '' then update public.leads set state = fd ->> 'state' where id = l.id; filled := array_append(filled, 'state'::text); end if;
  if coalesce(l.district, '') = '' and coalesce(fd ->> 'district', '') <> '' then update public.leads set district = fd ->> 'district' where id = l.id; filled := array_append(filled, 'district'::text); end if;
  if coalesce(l.programme, '') = '' and coalesce(fd ->> 'programme_applied', '') <> '' then update public.leads set programme = fd ->> 'programme_applied' where id = l.id; filled := array_append(filled, 'programme'::text); end if;
  perform public._app_lead_submitted(a.lead_id, actor, 'Online application submitted');
  if cardinality(filled) > 0 then perform public._log_activity(a.lead_id, actor, 'LEAD_COMPLETED_FROM_APPLICATION', 'Empty lead details completed from the application', jsonb_build_object('fields', filled)); end if;
  perform public._app_event(a.id, actor, 'SUBMITTED', jsonb_build_object('reference', a.reference_number, 'lead_fields_completed', filled));
  perform public._log_activity(a.lead_id, actor, 'APPLICATION_SUBMITTED', 'Online application ' || a.reference_number || ' submitted', jsonb_build_object('reference', a.reference_number));
  perform public._audit(actor, 'APPLICATION_SUBMITTED', 'application', a.id::text, jsonb_build_object('method', 'ONLINE', 'reference', a.reference_number));
  return jsonb_build_object('id', a.id, 'status', a.app_status, 'already_submitted', false, 'reference_number', a.reference_number);
end $$;

create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  m13 constant text := '0013_fix_scoped_dashboard_functions.sql'; m14 constant text := '0014_import_batch_management.sql'; m15 constant text := '0015_test_scope_and_import_cleanup_consistency.sql'; m16 constant text := '0016_unrestricted_lead_distribution.sql'; m17 constant text := '0017_manual_and_bulk_lead_deletion.sql'; m18 constant text := '0018_fix_manual_lead_deletion.sql'; m19 constant text := '0019_online_offline_application_management.sql'; m20 constant text := '0020_fix_application_creation_workflow.sql';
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
    ['crm_application_stats','p_scope text', m19],
    ['crm_application_start_new','p_method text, p_student jsonb, p_data jsonb, p_assign_to uuid, p_auto boolean', m20]];
  req_col text[][] := array[['import_batches','is_test',m13],['import_batches','override_capacity',m13],['import_batches','test_cleaned_at',m13],
    ['import_batches','test_cleaned_by',m13],['import_batches','test_cleanup_summary',m13],['leads','is_synthetic',m13],['leads','import_batch_id',m13],
    ['applications','app_status',m19],['applications','method',m19],['applications','form_data',m19],['applications','submitted_data',m19],['applications','pdf_snapshot_path',m19],['application_documents','storage_path',m19],['application_history','event',m19],
    ['import_batches','cleanup_status',m14],['import_batches','cleaned_at',m14],['import_batches','cleaned_by',m14],['import_batches','cleanup_summary',m14]];
  missing jsonb := '[]'; i int; oid_ oid;
begin
  -- Administrators through the app; or a database administrator in the Supabase SQL Editor (no app user, session user is postgres).
  if auth.uid() is not null or session_user not in ('postgres', 'supabase_admin') then perform public._require_admin(); end if;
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
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', m13, 'latest_migration', m20, 'missing', missing, 'checked_at', now());
end $$;

revoke execute on function public.crm_application_start_new(text, jsonb, jsonb, uuid, boolean), public.crm_application_save(uuid, jsonb, integer, integer), public.crm_application_submit(uuid, integer), public.crm_schema_compat() from public, anon, authenticated, service_role;
grant execute on function public.crm_application_start_new(text, jsonb, jsonb, uuid, boolean), public.crm_application_save(uuid, jsonb, integer, integer), public.crm_application_submit(uuid, integer), public.crm_schema_compat() to authenticated;

notify pgrst, 'reload schema';
