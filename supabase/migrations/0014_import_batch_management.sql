-- 0014_import_batch_management.sql
-- Dashboard "Manage Imports": per-batch overview, a previewed + phrase-confirmed cleanup that works on one or several import batches at once,
-- and cleanup status on the (kept) import history. Additive and safe to re-run. Nothing is deleted when this file is applied.
--
-- What "Delete imported leads" means (and what it never touches):
--   * It deletes the CRM records created by the selected batches (leads and their dependent rows) ONLY when every rule below allows it.
--   * It removes the selected batches' REPEAT enquiries from students who already existed, leaving the student and their original history.
--   * The import batch row (file name, counts, who/when) is KEPT as history and marked CLEANED_UP / PARTIALLY_CLEANED.
--   * Uploaded file contents (staged rows) are separate: they are purged automatically by the retention job and are not touched here.
--   * Users, auth, profiles, settings, integrations, cron jobs, Vault and the audit log are never touched.
-- Eligibility (per lead created by a selected batch):
--   always protected     : any admission record, an enquiry from another source or another (unselected) import, an inbound WhatsApp message
--   production batches   : additionally protected when there is an application, any WhatsApp message, a call log (recorded contact), a follow-up,
--                          a counsellor note, or a status change made after the import. Manually (re)assigned leads and possible duplicates of
--                          students outside the import need MANUAL REVIEW and are never deleted.
--   batches marked TEST  : the lead must be flagged as test data (crm_set_batch_test_flag) or carry every strict test marker; test call logs,
--                          follow-ups and applications are removed with the lead.

alter table public.import_batches add column if not exists cleanup_status text not null default 'NONE';
alter table public.import_batches add column if not exists cleaned_at timestamptz;
alter table public.import_batches add column if not exists cleaned_by uuid references public.user_profiles(id) on delete set null;
alter table public.import_batches add column if not exists cleanup_summary jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'import_batches_cleanup_status_chk') then
    alter table public.import_batches add constraint import_batches_cleanup_status_chk check (cleanup_status in ('NONE', 'PARTIALLY_CLEANED', 'CLEANED_UP'));
  end if;
end $$;
create index if not exists leads_import_batch_idx on public.leads (import_batch_id) where import_batch_id is not null;
create index if not exists lead_enquiries_import_batch_idx on public.lead_enquiries (import_batch_id) where import_batch_id is not null;

-- ───────────────────────── eligibility ─────────────────────────
create or replace function public._import_cleanup_classify(p_batches uuid[])
returns table (batch_id uuid, lead_id uuid, lead_code text, verdict text, reasons text[])
language sql stable security definer set search_path = public as $$
  with cand as (
    select l.id, l.lead_code, l.import_batch_id as bid, b.is_test, l.is_synthetic,
      (l.full_name ~* '^\s*test([^[:alpha:]]|$)' and (l.email is null or l.email ~* '@example\.(com|org|net)$')
        and exists (select 1 from public.lead_notes n where n.lead_id = l.id and n.body ~* 'TEST\s+DATA.{0,6}DO\s+NOT\s+CONTACT')) as strict_ok,
      array_remove(array[
        case when l.admission_confirmed_at is not null or exists (select 1 from public.admissions a where a.lead_id = l.id) then 'has an admission record' end,
        case when exists (select 1 from public.lead_enquiries e where e.lead_id = l.id and (e.import_batch_id is null or not (e.import_batch_id = any (p_batches)))) then 'has an enquiry from another source or another import' end,
        case when exists (select 1 from public.whatsapp_messages m where m.lead_id = l.id and m.direction = 'INBOUND') then 'has an inbound WhatsApp message' end
      ], null) as hard,
      array_remove(array[
        case when l.application_submitted_at is not null or exists (select 1 from public.applications ap where ap.lead_id = l.id) then 'has an application' end,
        case when exists (select 1 from public.whatsapp_messages m where m.lead_id = l.id) then 'has WhatsApp communication' end,
        case when exists (select 1 from public.call_logs c where c.lead_id = l.id) then 'has recorded contact with the student' end,
        case when exists (select 1 from public.follow_ups f where f.lead_id = l.id) then 'has counsellor follow-up activity' end,
        case when exists (select 1 from public.lead_notes n where n.lead_id = l.id and n.body not like 'Import remark:%') then 'has counsellor notes' end,
        case when exists (select 1 from public.lead_status_history h where h.lead_id = l.id and h.previous_stage is not null and coalesce(h.note, '') not like 'Status set by bulk import%') then 'status changed after the import' end
      ], null) as work,
      array_remove(array[
        case when exists (select 1 from public.lead_assignments a where a.lead_id = l.id and a.method <> 'IMPORT') then 'was assigned or reassigned manually' end,
        case when exists (select 1 from public.duplicate_candidates d where d.status = 'OPEN' and (
            (d.lead_id = l.id and not exists (select 1 from public.leads x where x.id = d.matched_lead_id and x.import_batch_id = any (p_batches)))
         or (d.matched_lead_id = l.id and not exists (select 1 from public.leads x where x.id = d.lead_id and x.import_batch_id = any (p_batches))))) then 'may be a duplicate of a student outside this import' end
      ], null) as soft
    from public.leads l join public.import_batches b on b.id = l.import_batch_id
    where l.import_batch_id = any (p_batches) and l.deleted_at is null)
  select c.bid, c.id, c.lead_code,
    case when cardinality(c.hard) > 0 then 'PROTECTED'
         when c.is_test then (case when c.is_synthetic or c.strict_ok then 'DELETE' else 'PROTECTED' end)
         when cardinality(c.work) > 0 then 'PROTECTED'
         when cardinality(c.soft) > 0 then 'REVIEW'
         else 'DELETE' end,
    case when cardinality(c.hard) > 0 then c.hard
         when c.is_test then (case when c.is_synthetic or c.strict_ok then '{}'::text[] else array['not flagged as test data'] end)
         when cardinality(c.work) > 0 then c.work
         else c.soft end
  from cand c
$$;

-- Repeat enquiries added by the selected batches to students who stay in the CRM. The student keeps every other enquiry.
create or replace function public._import_cleanup_repeats(p_batches uuid[], p_delete uuid[])
returns table (enquiry_id uuid, lead_id uuid, batch_id uuid)
language sql stable security definer set search_path = public as $$
  select e.id, e.lead_id, e.import_batch_id from public.lead_enquiries e
   where e.import_batch_id = any (p_batches) and e.was_duplicate and not (e.lead_id = any (p_delete))
     and exists (select 1 from public.lead_enquiries o where o.lead_id = e.lead_id and o.id <> e.id and not (o.import_batch_id = any (p_batches) and o.was_duplicate))
$$;

create or replace function public._import_cleanup_dependents(p_ids uuid[], p_repeats integer) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'leads', cardinality(p_ids),
    'repeat_enquiries', p_repeats,
    'enquiries', (select count(*) from public.lead_enquiries where lead_id = any (p_ids)),
    'assignments', (select count(*) from public.lead_assignments where lead_id = any (p_ids)),
    'call_logs', (select count(*) from public.call_logs where lead_id = any (p_ids)),
    'follow_ups', (select count(*) from public.follow_ups where lead_id = any (p_ids)),
    'status_history', (select count(*) from public.lead_status_history where lead_id = any (p_ids)),
    'notes', (select count(*) from public.lead_notes where lead_id = any (p_ids)),
    'applications', (select count(*) from public.applications where lead_id = any (p_ids)),
    'notifications', (select count(*) from public.notifications where lead_id = any (p_ids)),
    'duplicate_review', (select count(*) from public.duplicate_candidates where lead_id = any (p_ids) or matched_lead_id = any (p_ids)),
    'consent_records', (select count(*) from public.consent_records where lead_id = any (p_ids)),
    'whatsapp_messages', (select count(*) from public.whatsapp_messages where lead_id = any (p_ids)))
$$;

-- The whole plan in one place so preview and execute can never disagree.
create or replace function public._import_cleanup_plan(p_batches uuid[]) returns jsonb
language sql stable security definer set search_path = public as $$
  with rows_ as materialized (select c.*, b.batch_code from public._import_cleanup_classify(p_batches) c join public.import_batches b on b.id = c.batch_id),
  del as (select coalesce(array_agg(lead_id), '{}') as ids from rows_ where verdict = 'DELETE'),
  rep as materialized (select r.* from del d, lateral public._import_cleanup_repeats(p_batches, d.ids) r)
  select jsonb_build_object(
    'lead_ids', to_jsonb((select ids from del)),
    'repeat_ids', coalesce((select jsonb_agg(enquiry_id) from rep), '[]'::jsonb),
    'protected', coalesce((select jsonb_agg(jsonb_build_object('batch_code', batch_code, 'lead_code', lead_code, 'reasons', reasons) order by batch_code, lead_code) from rows_ where verdict = 'PROTECTED'), '[]'::jsonb),
    'review', coalesce((select jsonb_agg(jsonb_build_object('batch_code', batch_code, 'lead_code', lead_code, 'reasons', reasons) order by batch_code, lead_code) from rows_ where verdict = 'REVIEW'), '[]'::jsonb),
    'per_batch', coalesce((select jsonb_agg(jsonb_build_object(
        'id', b.id, 'batch_code', b.batch_code, 'file_name', b.file_name, 'created_at', b.created_at, 'is_test', b.is_test, 'mode', case when b.is_test then 'TEST' else 'PRODUCTION' end,
        'total_rows', b.total_rows, 'created_count', b.created_count, 'repeat_count', b.repeat_count,
        'cleanup_status', case when b.cleanup_status <> 'NONE' then b.cleanup_status when b.test_cleaned_at is not null then 'CLEANED_UP' else 'NONE' end,
        'leads_now', coalesce(c.n, 0), 'eligible_leads', coalesce(c.d, 0), 'protected', coalesce(c.p, 0), 'manual_review', coalesce(c.r, 0), 'eligible_repeats', coalesce(r.n, 0)) order by b.created_at)
      from public.import_batches b
      left join (select batch_id, count(*) n, count(*) filter (where verdict = 'DELETE') d, count(*) filter (where verdict = 'PROTECTED') p, count(*) filter (where verdict = 'REVIEW') r from rows_ group by 1) c on c.batch_id = b.id
      left join (select batch_id, count(*) n from rep group by 1) r on r.batch_id = b.id
      where b.id = any (p_batches)), '[]'::jsonb))
$$;

create or replace function public._import_cleanup_validate(p_batches uuid[]) returns uuid[]
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[];
begin
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_batches, '{}')) x;
  if cardinality(ids) = 0 then raise exception 'Select at least one import' using errcode = 'P0001'; end if;
  if cardinality(ids) > 50 then raise exception 'Select at most 50 imports at a time' using errcode = 'P0001'; end if;
  if (select count(*) from public.import_batches where id = any (ids)) <> cardinality(ids) then raise exception 'Import not found' using errcode = 'P0001'; end if;
  return ids;
end $$;

-- ───────────────────────── administrator RPCs ─────────────────────────
create or replace function public.crm_import_batches_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
    select b.created_at, jsonb_build_object(
      'id', b.id, 'batch_code', b.batch_code, 'file_name', b.file_name, 'created_at', b.created_at, 'uploaded_by', p.full_name,
      'source_category', b.source_category, 'campaign_name', b.campaign_name, 'total_rows', b.total_rows, 'created_count', b.created_count,
      'repeat_count', b.repeat_count, 'review_count', b.review_count, 'invalid_rows', b.invalid_rows, 'skipped_count', b.skipped_count, 'failed_count', b.failed_count, 'status', b.status, 'is_test', b.is_test,
      'classification', case when b.is_test then 'TEST' else 'PRODUCTION' end,
      'cleanup_status', case when b.cleanup_status <> 'NONE' then b.cleanup_status when b.test_cleaned_at is not null then 'CLEANED_UP' else 'NONE' end,
      'cleaned_at', coalesce(b.cleaned_at, b.test_cleaned_at),
      'leads_now', coalesce(m.n, 0), 'assigned_now', coalesce(m.a, 0), 'unassigned_now', coalesce(m.u, 0), 'contacted_now', coalesce(m.c, 0),
      'applications_now', coalesce(m.ap, 0), 'confirmed_now', coalesce(m.cf, 0)) as j
    from public.import_batches b
    left join public.user_profiles p on p.id = b.uploaded_by
    left join lateral (select count(*) n, count(*) filter (where l.assigned_to is not null) a, count(*) filter (where l.assigned_to is null) u,
        count(*) filter (where l.first_contacted_at is not null) c, count(*) filter (where l.application_submitted_at is not null) ap,
        count(*) filter (where l.admission_confirmed_at is not null) cf
      from public.leads l where l.import_batch_id = b.id and l.deleted_at is null) m on true
    order by b.created_at desc limit 500) x), '[]'::jsonb);
end $$;

create or replace function public.crm_import_cleanup_preview(p_batches uuid[]) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[]; plan jsonb; lead_ids uuid[]; nrep integer; per jsonb;
begin
  perform public._require_admin();
  ids := public._import_cleanup_validate(p_batches);
  plan := public._import_cleanup_plan(ids);
  select coalesce(array_agg(x::uuid), '{}') into lead_ids from jsonb_array_elements_text(plan -> 'lead_ids') x;
  nrep := jsonb_array_length(plan -> 'repeat_ids');
  per := plan -> 'per_batch';
  return jsonb_build_object(
    'batches', per,
    'totals', jsonb_build_object(
      'records_originally_imported', (select coalesce(sum(total_rows), 0) from public.import_batches where id = any (ids)),
      'leads_in_selected_batches', (select coalesce(sum((x ->> 'leads_now')::int), 0) from jsonb_array_elements(per) x),
      'eligible_leads', cardinality(lead_ids),
      'eligible_repeat_enquiries', nrep,
      'protected', jsonb_array_length(plan -> 'protected'),
      'manual_review', jsonb_array_length(plan -> 'review'),
      'leads_remaining_after', (select count(*) from public.leads where deleted_at is null) - cardinality(lead_ids)),
    'will_delete', public._import_cleanup_dependents(lead_ids, nrep),
    'protected', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(plan -> 'protected') e limit 200) q),
    'manual_review', (select coalesce(jsonb_agg(e), '[]'::jsonb) from (select e from jsonb_array_elements(plan -> 'review') e limit 200) q),
    'already_cleaned', cardinality(lead_ids) = 0 and nrep = 0 and not exists (select 1 from jsonb_array_elements(per) x where x ->> 'cleanup_status' = 'NONE'),
    'preserved', 'Users, profiles, authentication, settings, cron jobs, integrations and the audit log are never touched. The import records stay in Import History.');
end $$;

create or replace function public.crm_import_cleanup_execute(p_batches uuid[], p_phrase text, p_expected_leads integer, p_expected_repeats integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public._require_admin(); ids uuid[]; plan jsonb; lead_ids uuid[]; rep_ids uuid[]; affected uuid[]; matched uuid[];
  pre jsonb; n integer := 0; nrep integer := 0; el jsonb; left_n integer; status_ text; results jsonb := '[]'::jsonb; codes text[];
begin
  if p_phrase is distinct from 'DELETE IMPORTED LEADS' then raise exception 'Type DELETE IMPORTED LEADS exactly to confirm' using errcode = 'P0001'; end if;
  ids := public._import_cleanup_validate(p_batches);
  perform 1 from public.import_batches where id = any (ids) order by id for update;
  -- Lock every lead the cleanup could touch BEFORE evaluating eligibility: a concurrent call log / follow-up / admission on one of them
  -- either commits first (and then protects the lead) or waits until this transaction is finished.
  perform 1 from public.leads where import_batch_id = any (ids) or id in (select e.lead_id from public.lead_enquiries e where e.import_batch_id = any (ids)) order by id for update;
  plan := public._import_cleanup_plan(ids);
  select coalesce(array_agg(x::uuid), '{}') into lead_ids from jsonb_array_elements_text(plan -> 'lead_ids') x;
  select coalesce(array_agg(x::uuid), '{}') into rep_ids from jsonb_array_elements_text(plan -> 'repeat_ids') x;
  if cardinality(lead_ids) = 0 and cardinality(rep_ids) = 0 then
    if not exists (select 1 from jsonb_array_elements(plan -> 'per_batch') x where x ->> 'cleanup_status' = 'NONE') then
      return jsonb_build_object('already_cleaned', true, 'leads_deleted', 0, 'repeat_enquiries_removed', 0);   -- idempotent repeat of a finished cleanup
    end if;
    raise exception 'Nothing in the selected imports is eligible for deletion' using errcode = 'P0001';
  end if;
  if p_expected_leads is distinct from cardinality(lead_ids) or p_expected_repeats is distinct from cardinality(rep_ids) then
    raise exception 'The records changed since the preview (% leads and % repeat enquiries are eligible now). Review the preview again.', cardinality(lead_ids), cardinality(rep_ids) using errcode = 'P0001';
  end if;
  pre := public._import_cleanup_dependents(lead_ids, cardinality(rep_ids));
  select coalesce(array_agg(distinct x), '{}') into matched from (
    select matched_lead_id x from public.duplicate_candidates where lead_id = any (lead_ids) and not (matched_lead_id = any (lead_ids))
    union select lead_id from public.duplicate_candidates where matched_lead_id = any (lead_ids) and not (lead_id = any (lead_ids))) q;
  select coalesce(array_agg(distinct lead_id), '{}') into affected from public.lead_enquiries where id = any (rep_ids);

  perform set_config('app.maintenance', 'on', true);                    -- history tables are append-only except for maintenance RPCs
  delete from public.lead_enquiries where id = any (rep_ids);            -- only the selected imports' repeat enquiries; the student keeps everything else
  get diagnostics nrep = row_count;
  update public.leads l set
      total_enquiries = greatest(1, (select count(*) from public.lead_enquiries e where e.lead_id = l.id)),
      latest_channel = coalesce((select e.channel from public.lead_enquiries e where e.lead_id = l.id order by e.received_at desc limit 1), l.latest_channel),
      version = l.version + 1
    where l.id = any (affected);
  delete from public.whatsapp_messages where lead_id = any (lead_ids);
  delete from public.whatsapp_conversations where lead_id = any (lead_ids);
  delete from public.leads where id = any (lead_ids);                    -- every other dependent row cascades
  get diagnostics n = row_count;
  update public.leads l set needs_review = exists (select 1 from public.duplicate_candidates d where d.status = 'OPEN' and (d.lead_id = l.id or d.matched_lead_id = l.id))
   where l.id = any (matched);

  for el in select * from jsonb_array_elements(plan -> 'per_batch') loop
    if (el ->> 'eligible_leads')::int = 0 and (el ->> 'eligible_repeats')::int = 0 then continue; end if;
    select count(*) into left_n from public.leads where import_batch_id = (el ->> 'id')::uuid and deleted_at is null;
    status_ := case when left_n = 0 then 'CLEANED_UP' else 'PARTIALLY_CLEANED' end;
    update public.import_batches set cleanup_status = status_, cleaned_at = now(), cleaned_by = actor, updated_at = now(),
        cleanup_summary = jsonb_build_object('leads_deleted', (el ->> 'eligible_leads')::int, 'repeat_enquiries_removed', (el ->> 'eligible_repeats')::int,
                                             'protected', (el ->> 'protected')::int, 'manual_review', (el ->> 'manual_review')::int, 'leads_remaining', left_n),
        test_cleaned_at = case when is_test and status_ = 'CLEANED_UP' then now() else test_cleaned_at end,
        test_cleaned_by = case when is_test and status_ = 'CLEANED_UP' then actor else test_cleaned_by end
      where id = (el ->> 'id')::uuid;
    results := results || jsonb_build_object('id', el ->> 'id', 'batch_code', el ->> 'batch_code', 'cleanup_status', status_, 'leads_remaining', left_n);
  end loop;
  select array_agg(x ->> 'batch_code') into codes from jsonb_array_elements(plan -> 'per_batch') x;
  perform public._audit(actor, 'IMPORT_BATCHES_CLEANED', 'import_batch', ids[1]::text,
          jsonb_build_object('batches', codes, 'leads_deleted', n, 'repeat_enquiries_removed', nrep, 'deleted', pre));
  return jsonb_build_object('leads_deleted', n, 'repeat_enquiries_removed', nrep, 'deleted', pre, 'batches', results);
end $$;

-- ───────────────────────── grants: administrators only (enforced again inside each function) ─────────────────────────
revoke execute on function public._import_cleanup_classify(uuid[]), public._import_cleanup_repeats(uuid[], uuid[]), public._import_cleanup_dependents(uuid[], integer),
  public._import_cleanup_plan(uuid[]), public._import_cleanup_validate(uuid[]), public.crm_import_batches_overview(), public.crm_import_cleanup_preview(uuid[]),
  public.crm_import_cleanup_execute(uuid[], text, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.crm_import_batches_overview(), public.crm_import_cleanup_preview(uuid[]), public.crm_import_cleanup_execute(uuid[], text, integer, integer) to authenticated;

-- ───────────────────────── compatibility report: now also covers 0014 ─────────────────────────
create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  m13 constant text := '0013_fix_scoped_dashboard_functions.sql'; m14 constant text := '0014_import_batch_management.sql';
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
    ['crm_import_cleanup_execute','p_batches uuid[], p_phrase text, p_expected_leads integer, p_expected_repeats integer', m14]];
  req_col text[][] := array[['import_batches','is_test',m13],['import_batches','override_capacity',m13],['import_batches','test_cleaned_at',m13],
    ['import_batches','test_cleaned_by',m13],['import_batches','test_cleanup_summary',m13],['leads','is_synthetic',m13],['leads','import_batch_id',m13],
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
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', m13, 'latest_migration', m14, 'missing', missing, 'checked_at', now());
end $$;
revoke execute on function public.crm_schema_compat() from public, anon, authenticated, service_role;
grant execute on function public.crm_schema_compat() to authenticated;

notify pgrst, 'reload schema';
