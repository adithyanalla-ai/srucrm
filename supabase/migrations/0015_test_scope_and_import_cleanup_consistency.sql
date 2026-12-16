-- 0015 — complete test-data isolation, separate production/test counsellor capacity, cumulative import-cleanup history.
-- Safe to re-run. Deletes NOTHING; no data is changed by this migration.
-- Production is the default everywhere: test leads (is_synthetic) never consume production capacity or appear in production counts.

-- ───────────────────────── capacity buckets ─────────────────────────
-- Assignments made today to p_counsellor, counted separately for production leads (p_test = false) and test leads (p_test = true).
create or replace function public._assignments_today(p_counsellor uuid, p_test boolean) returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::integer from public.lead_assignments a join public.leads l on l.id = a.lead_id
   where a.assigned_to = p_counsellor and a.assigned_at >= public._ist_day_start() and l.is_synthetic = p_test
$$;
revoke execute on function public._assignments_today(uuid, boolean) from public, anon, authenticated, service_role;

-- Round-robin auto-assignment: capacity is counted in the bucket (production / test) of the lead being assigned.
create or replace function public._auto_assign(p_lead uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare cfg jsonb; ids uuid[]; idx int; pick uuid; is_t boolean; tries int := 0; n int;
begin
  select coalesce((select l.is_synthetic from public.leads l where l.id = p_lead), false) into is_t;
  select value into cfg from public.app_settings where key = 'auto_assignment' for update;
  if cfg is null or coalesce((cfg ->> 'enabled')::boolean, false) = false then return null; end if;

  select array_agg(p.id order by p.full_name, p.id) into ids
    from public.user_profiles p
   where p.role = 'COUNSELLOR' and p.is_active and p.is_available
     and public._assignments_today(p.id, is_t) < p.daily_capacity;
  n := coalesce(cardinality(ids), 0);
  if n = 0 then return null; end if;

  idx := coalesce((cfg ->> 'last_index')::int, -1);
  idx := (idx + 1) % n;
  pick := ids[idx + 1];
  perform public._assign_one(p_lead, pick, null, 'ROUND_ROBIN', 'Automatic round-robin');
  update public.app_settings set value = jsonb_set(value, '{last_index}', to_jsonb(idx)), updated_at = now() where key = 'auto_assignment';
  return pick;
end $$;

-- Fair distribution within a bucket. The 0-argument form stays as the production wrapper.
create or replace function public._import_pick_counsellor(p_test boolean) returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.user_profiles p
   where p.role = 'COUNSELLOR' and p.is_active and p.is_available and public._assignments_today(p.id, p_test) < p.daily_capacity
   order by public._assignments_today(p.id, p_test),
            (select max(a.assigned_at) from public.lead_assignments a where a.assigned_to = p.id) nulls first, p.id
   limit 1
$$;
create or replace function public._import_pick_counsellor() returns uuid
language sql stable security definer set search_path = public as $$ select public._import_pick_counsellor(false) $$;
create or replace function public._import_has_capacity(p_counsellor uuid, p_test boolean) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select public._assignments_today(p.id, p_test) < p.daily_capacity
                     from public.user_profiles p where p.id = p_counsellor and p.role = 'COUNSELLOR' and p.is_active and p.is_available), false)
$$;
create or replace function public._import_has_capacity(p_counsellor uuid) returns boolean
language sql stable security definer set search_path = public as $$ select public._import_has_capacity(p_counsellor, false) $$;
revoke execute on function public._import_pick_counsellor(boolean), public._import_pick_counsellor(), public._import_has_capacity(uuid, boolean), public._import_has_capacity(uuid)
  from public, anon, authenticated, service_role;

-- Import chunk processing: capacity is checked in the batch's own bucket (a test batch never uses production capacity).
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
          counsellor := case b.assignment_mode when 'SINGLE' then b.assign_to when 'COLUMN' then r.assignee_id when 'AUTO' then public._import_pick_counsellor(b.is_test) end;
          v_cap_hit := false;
          if counsellor is not null and b.assignment_mode <> 'AUTO' and not b.override_capacity and not public._import_has_capacity(counsellor, b.is_test) then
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

-- ───────────────────────── scope-aware sidebar counts ─────────────────────────
create or replace function public.crm_nav_counts(p_scope text) returns jsonb
language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'unassigned', (select count(*) from public.leads where deleted_at is null and public._scope_ok(is_synthetic, p_scope) and assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'new_leads', (select count(*) from public.leads where deleted_at is null and public._scope_ok(is_synthetic, p_scope) and stage = 'NEW_LEAD'),
    'overdue', (select count(*) from public.follow_ups f join public.leads l on l.id = f.lead_id where f.status = 'PENDING' and f.scheduled_at < now() and public._scope_ok(l.is_synthetic, p_scope)),
    'due_today', (select count(*) from public.follow_ups f join public.leads l on l.id = f.lead_id, (select public._ist_day_start() s) d
                   where f.status = 'PENDING' and f.scheduled_at >= d.s and f.scheduled_at < d.s + interval '1 day' and public._scope_ok(l.is_synthetic, p_scope)),
    'unread_messages', (select coalesce(sum(c.unread_count), 0) from public.whatsapp_conversations c left join public.leads l on l.id = c.lead_id where c.lead_id is null or public._scope_ok(l.is_synthetic, p_scope)),
    'unread_notifications', (select count(*) from public.notifications n left join public.leads l on l.id = n.lead_id
                              where n.user_id = auth.uid() and not n.is_read and (n.lead_id is null or public._scope_ok(l.is_synthetic, p_scope))),
    'duplicates', (select count(*) from public.leads where deleted_at is null and needs_review and public._scope_ok(is_synthetic, p_scope))
  )
$$;
create or replace function public.crm_nav_counts() returns jsonb
language sql stable security invoker set search_path = public as $$ select public.crm_nav_counts('PRODUCTION') $$;

-- ───────────────────────── team snapshot: production by default, test counted separately ─────────────────────────
create or replace function public.crm_team_snapshot(p_scope text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d0 timestamptz := public._ist_day_start();
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'is_active', p.is_active, 'is_available', p.is_available, 'daily_capacity', p.daily_capacity,
    'assigned_today', public._assignments_today(p.id, case when upper(coalesce(p_scope, 'PRODUCTION')) = 'TEST' then true else false end),
    'assigned_today_production', public._assignments_today(p.id, false),
    'assigned_today_test', public._assignments_today(p.id, true),
    'total_assigned', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope)),
    'uncontacted', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and l.stage = 'NEW_LEAD'),
    'followups_due', (select count(*) from public.follow_ups f join public.leads l on l.id = f.lead_id where f.counsellor_id = p.id and f.status = 'PENDING' and public._scope_ok(l.is_synthetic, p_scope) and f.scheduled_at >= d0 and f.scheduled_at < d0 + interval '1 day'),
    'overdue', (select count(*) from public.follow_ups f join public.leads l on l.id = f.lead_id where f.counsellor_id = p.id and f.status = 'PENDING' and public._scope_ok(l.is_synthetic, p_scope) and f.scheduled_at < now()),
    'interested', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and l.first_interested_at is not null),
    'qualified', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and l.first_qualified_at is not null),
    'applications', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and l.application_submitted_at is not null),
    'confirmed', (select count(*) from public.leads l where l.assigned_to = p.id and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope) and l.admission_confirmed_at is not null)
  ) order by p.full_name) from public.user_profiles p where p.role = 'COUNSELLOR'), '[]'::jsonb);
end $$;
create or replace function public.crm_team_snapshot() returns jsonb
language sql stable security definer set search_path = public as $$ select public.crm_team_snapshot('PRODUCTION') $$;

-- Assignment audit: production capacity and test assignments reported separately.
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
         'assigned_today', public._assignments_today(p.id, false), 'assigned_today_test', public._assignments_today(p.id, true),
         'remaining_today', greatest(p.daily_capacity - public._assignments_today(p.id, false), 0),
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
-- Import overview: preserved history (deleted / protected / remaining, who cleaned and when).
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
      'cleaned_by_name', cp.full_name,
      'original_records', b.total_rows,
      'imported_leads', b.created_count,
      'deleted_leads', coalesce((b.cleanup_summary ->> 'leads_deleted')::int, 0),
      'deleted_repeats', coalesce((b.cleanup_summary ->> 'repeat_enquiries_removed')::int, 0),
      'protected_leads', coalesce((b.cleanup_summary ->> 'protected')::int, 0),
      'manual_review_leads', coalesce((b.cleanup_summary ->> 'manual_review')::int, 0),
      'remaining_leads', coalesce(m.n, 0),
      'leads_now', coalesce(m.n, 0), 'assigned_now', coalesce(m.a, 0), 'unassigned_now', coalesce(m.u, 0), 'contacted_now', coalesce(m.c, 0),
      'applications_now', coalesce(m.ap, 0), 'confirmed_now', coalesce(m.cf, 0)) as j
    from public.import_batches b
    left join public.user_profiles p on p.id = b.uploaded_by
    left join public.user_profiles cp on cp.id = b.cleaned_by
    left join lateral (select count(*) n, count(*) filter (where l.assigned_to is not null) a, count(*) filter (where l.assigned_to is null) u,
        count(*) filter (where l.first_contacted_at is not null) c, count(*) filter (where l.application_submitted_at is not null) ap,
        count(*) filter (where l.admission_confirmed_at is not null) cf
      from public.leads l where l.import_batch_id = b.id and l.deleted_at is null) m on true
    order by b.created_at desc limit 500) x), '[]'::jsonb);
end $$;
-- Cleanup execution (unchanged rules) — the history summary is now cumulative across repeated cleanups of the same batch.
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
        cleanup_summary = jsonb_build_object('leads_deleted', coalesce((cleanup_summary ->> 'leads_deleted')::int, 0) + (el ->> 'eligible_leads')::int,
                                             'repeat_enquiries_removed', coalesce((cleanup_summary ->> 'repeat_enquiries_removed')::int, 0) + (el ->> 'eligible_repeats')::int,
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
create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  m13 constant text := '0013_fix_scoped_dashboard_functions.sql'; m14 constant text := '0014_import_batch_management.sql'; m15 constant text := '0015_test_scope_and_import_cleanup_consistency.sql';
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
    ['crm_nav_counts','p_scope text', m15], ['crm_team_snapshot','', m15], ['crm_team_snapshot','p_scope text', m15]];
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
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', m13, 'latest_migration', m15, 'missing', missing, 'checked_at', now());
end $$;

-- ───────────────────────── grants (no GRANT ... ON ALL FUNCTIONS; helpers stay ungranted) ─────────────────────────
revoke execute on function public.crm_nav_counts(text), public.crm_nav_counts(), public.crm_team_snapshot(text), public.crm_team_snapshot(),
  public.crm_assignment_audit(), public.crm_import_batches_overview(), public.crm_import_cleanup_execute(uuid[], text, integer, integer),
  public.crm_schema_compat(), public.crm_import_process_chunk(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.crm_nav_counts(text), public.crm_nav_counts(), public.crm_team_snapshot(text), public.crm_team_snapshot(),
  public.crm_assignment_audit(), public.crm_import_batches_overview(), public.crm_import_cleanup_execute(uuid[], text, integer, integer),
  public.crm_schema_compat(), public.crm_import_process_chunk(uuid, integer) to authenticated;
-- _auto_assign stays ungranted (called only from SECURITY DEFINER ingest functions; create or replace keeps its ACL).

notify pgrst, 'reload schema';
