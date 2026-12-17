-- 0016 — unrestricted, fair lead distribution. Daily capacity becomes an informational DAILY LEAD TARGET: it never limits assignment.
-- Safe to re-run. Changes NO existing lead, assignment, counsellor, target or audit row; only function definitions are replaced.
-- (The column daily_capacity keeps its name so nothing that reads it breaks.)

-- Eligible receivers: active, available counsellors. Nothing else decides who may receive a lead.
-- ───────────────────────── automatic assignment (website / Meta / WhatsApp ingestion): persistent, concurrency-safe round robin ─────────────────────────
create or replace function public._auto_assign(p_lead uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare cfg jsonb; ids uuid[]; idx int; pick uuid; tries int := 0; n int;
begin
  select value into cfg from public.app_settings where key = 'auto_assignment' for update;
  if cfg is null or coalesce((cfg ->> 'enabled')::boolean, false) = false then return null; end if;

  select array_agg(p.id order by p.full_name, p.id) into ids
    from public.user_profiles p
   where p.role = 'COUNSELLOR' and p.is_active and p.is_available;
  n := coalesce(cardinality(ids), 0);
  if n = 0 then return null; end if;

  idx := coalesce((cfg ->> 'last_index')::int, -1);
  idx := (idx + 1) % n;
  pick := ids[idx + 1];
  perform public._assign_one(p_lead, pick, null, 'ROUND_ROBIN', 'Automatic round-robin');
  update public.app_settings set value = jsonb_set(value, '{last_index}', to_jsonb(idx)), updated_at = now() where key = 'auto_assignment';
  return pick;
end $$;

-- ───────────────────────── import pickers: fair, capacity-free ─────────────────────────
-- Within a batch: the eligible counsellor with the FEWEST leads from this batch (so counts never differ by more than one, across every chunk and retry);
-- ties go to the counsellor whose latest assignment is oldest (this rotates the starting counsellor from batch to batch), then by id.
create or replace function public._import_pick_counsellor_for_batch(p_batch uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.user_profiles p
   where p.role = 'COUNSELLOR' and p.is_active and p.is_available
   order by (select count(*) from public.leads l where l.import_batch_id = p_batch and l.assigned_to = p.id),
            (select max(a.assigned_at) from public.lead_assignments a where a.assigned_to = p.id) nulls first, p.id
   limit 1
$$;
-- Older signatures stay (nothing breaks) but no longer look at capacity.
create or replace function public._import_pick_counsellor(p_test boolean) returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.user_profiles p where p.role = 'COUNSELLOR' and p.is_active and p.is_available
   order by (select max(a.assigned_at) from public.lead_assignments a where a.assigned_to = p.id) nulls first, p.id limit 1
$$;
create or replace function public._import_pick_counsellor() returns uuid
language sql stable security definer set search_path = public as $$ select public._import_pick_counsellor(false) $$;
create or replace function public._import_has_capacity(p_counsellor uuid, p_test boolean) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_profiles p where p.id = p_counsellor and p.role = 'COUNSELLOR' and p.is_active and p.is_available)
$$;
create or replace function public._import_has_capacity(p_counsellor uuid) returns boolean
language sql stable security definer set search_path = public as $$ select public._import_has_capacity(p_counsellor, false) $$;
revoke execute on function public._import_pick_counsellor_for_batch(uuid), public._import_pick_counsellor(boolean), public._import_pick_counsellor(),
  public._import_has_capacity(uuid, boolean), public._import_has_capacity(uuid) from public, anon, authenticated, service_role;

-- Bulk import processing: no capacity checks; AUTO distributes equally.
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
          counsellor := case b.assignment_mode when 'SINGLE' then b.assign_to when 'COLUMN' then r.assignee_id when 'AUTO' then public._import_pick_counsellor_for_batch(p_batch) end;
          v_cap_hit := false;                                            -- daily targets never limit assignment
          if public._is_closed(stg) then
            counsellor := null;                                           -- closed / invalid leads are never given an owner by an import
            warns := warns || to_jsonb('Left unassigned: closed or invalid status'::text);
          end if;
          if counsellor is not null then
            perform public._assign_one(lid, counsellor, actor, 'IMPORT', 'Assigned by bulk import ' || b.batch_code);
            delete from public.notifications where lead_id = lid and kind = 'LEAD_ASSIGNED';
            asg := true;
          elsif b.assignment_mode = 'AUTO' and not public._is_closed(stg) then
            warns := warns || to_jsonb('Left unassigned: no active and available counsellor'::text);
          elsif b.assignment_mode = 'COLUMN' and not public._is_closed(stg) then
            warns := warns || to_jsonb('Left unassigned: no counsellor in the file'::text);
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
-- Team snapshot: adds target utilisation (may exceed 100%).
create or replace function public.crm_team_snapshot(p_scope text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d0 timestamptz := public._ist_day_start();
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'is_active', p.is_active, 'is_available', p.is_available, 'daily_capacity', p.daily_capacity, 'daily_target', p.daily_capacity,
    'assigned_today_pct', case when p.daily_capacity > 0 then round(100.0 * public._assignments_today(p.id, case when upper(coalesce(p_scope, 'PRODUCTION')) = 'TEST' then true else false end) / p.daily_capacity, 1) end,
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

-- ───────────────────────── distribute ALL unassigned leads evenly: preview + chunked execution ─────────────────────────
create or replace function public.crm_distribute_unassigned_preview(p_scope text default 'PRODUCTION') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare ids uuid[]; total integer; k integer; cs jsonb; closed_n integer; other_n integer; unavailable_n integer;
begin
  perform public._require_admin();
  select coalesce(array_agg(id order by created_at, id), '{}') into ids from (
    select id, created_at from public.leads where deleted_at is null and assigned_to is null and public._scope_ok(is_synthetic, p_scope)
       and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE') order by created_at, id limit 5000) q;
  select count(*) into total from public.leads where deleted_at is null and assigned_to is null and public._scope_ok(is_synthetic, p_scope)
     and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE');
  select count(*) into closed_n from public.leads where deleted_at is null and assigned_to is null and public._scope_ok(is_synthetic, p_scope)
     and stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE');
  select count(*) into other_n from public.leads where deleted_at is null and assigned_to is null and not public._scope_ok(is_synthetic, p_scope)
     and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE');
  select count(*) into unavailable_n from public.user_profiles where role = 'COUNSELLOR' and not (is_active and is_available);
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'full_name', x.full_name, 'daily_target', x.daily_capacity, 'assigned_today', x.today) order by x.rn), '[]'::jsonb), count(*)
    into cs, k from (
      select p.id, p.full_name, p.daily_capacity, public._assignments_today(p.id, false) as today,
             row_number() over (order by (select max(a.assigned_at) from public.lead_assignments a where a.assigned_to = p.id) nulls first, p.id) as rn
        from public.user_profiles p where p.role = 'COUNSELLOR' and p.is_active and p.is_available) x;
  return jsonb_build_object(
    'eligible_leads', total, 'lead_ids', to_jsonb(ids), 'truncated', total > cardinality(ids), 'available_counsellors', k,
    'counsellors', (select coalesce(jsonb_agg(c || jsonb_build_object('expected_new', case when k = 0 then 0 else total / k + case when (ord - 1) < total % k then 1 else 0 end end)), '[]'::jsonb)
                      from jsonb_array_elements(cs) with ordinality as t(c, ord)),
    'excluded', jsonb_build_object('closed_or_invalid', closed_n, 'other_scope', other_n, 'unavailable_counsellors', unavailable_n),
    'reason', case when k = 0 then 'No active and available counsellor' when total = 0 then 'There are no eligible unassigned leads' end);
end $$;

-- Assigns each still-unassigned, open lead of the chunk round-robin starting at p_offset. Leads that already have an owner are never touched.
create or replace function public.crm_distribute_unassigned_chunk(p_lead_ids uuid[], p_counsellors uuid[], p_offset integer default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); k integer := coalesce(cardinality(p_counsellors), 0); n integer := 0; sk integer := 0; lid uuid; l public.leads%rowtype; c uuid;
begin
  if k = 0 then raise exception 'No active and available counsellor' using errcode = 'P0001'; end if;
  if coalesce(cardinality(p_lead_ids), 0) > 500 then raise exception 'Too many leads in one chunk (max 500)' using errcode = 'P0001'; end if;
  foreach c in array p_counsellors loop
    if not exists (select 1 from public.user_profiles where id = c and role = 'COUNSELLOR' and is_active and is_available) then
      raise exception 'A selected counsellor is not active and available' using errcode = 'P0001'; end if;
  end loop;
  perform 1 from public.leads where id = any (p_lead_ids) order by id for update;     -- deterministic lock order: concurrent chunks cannot deadlock or double-assign
  for lid in select x from unnest(p_lead_ids) with ordinality as t(x, o) order by o loop
    select * into l from public.leads where id = lid;
    if not found or l.deleted_at is not null or l.assigned_to is not null or l.stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE') then sk := sk + 1; continue; end if;
    if public._assign_one(lid, p_counsellors[((coalesce(p_offset, 0) + n) % k) + 1], actor, 'BULK', 'Distributed evenly (all unassigned)') then n := n + 1; else sk := sk + 1; end if;
  end loop;
  perform public._audit(actor, 'LEADS_DISTRIBUTED', 'lead', null, jsonb_build_object('count', n, 'skipped', sk, 'counsellors', p_counsellors, 'mode', 'ALL_UNASSIGNED'));
  return jsonb_build_object('assigned', n, 'skipped', sk, 'next_offset', coalesce(p_offset, 0) + n);
end $$;

create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  m13 constant text := '0013_fix_scoped_dashboard_functions.sql'; m14 constant text := '0014_import_batch_management.sql'; m15 constant text := '0015_test_scope_and_import_cleanup_consistency.sql'; m16 constant text := '0016_unrestricted_lead_distribution.sql';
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
    ['crm_distribute_unassigned_preview','p_scope text', m16], ['crm_distribute_unassigned_chunk','p_lead_ids uuid[], p_counsellors uuid[], p_offset integer', m16]];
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
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', m13, 'latest_migration', m16, 'missing', missing, 'checked_at', now());
end $$;

-- ───────────────────────── grants ─────────────────────────
revoke execute on function public.crm_distribute_unassigned_preview(text), public.crm_distribute_unassigned_chunk(uuid[], uuid[], integer),
  public.crm_team_snapshot(text), public.crm_schema_compat(), public.crm_import_process_chunk(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.crm_distribute_unassigned_preview(text), public.crm_distribute_unassigned_chunk(uuid[], uuid[], integer),
  public.crm_team_snapshot(text), public.crm_schema_compat(), public.crm_import_process_chunk(uuid, integer) to authenticated;
-- _auto_assign keeps its existing (ungranted) ACL.

notify pgrst, 'reload schema';
