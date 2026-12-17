-- 0017 — administrator-controlled deletion of individual / selected leads (without deleting a whole import batch).
-- Safe to re-run. Deletes NOTHING when applied. Reuses the 0012–0015 safe-deletion architecture (classification → preview → typed confirmation → one transaction).
--
-- Rules (enforced in the database, not only in the interface):
--   * administrators only (each function begins with _require_admin(); authenticated users have no DELETE privilege/policy on leads)
--   * ALWAYS protected, for every lead (no override): a confirmed admission / admission record, and any application whose fee/payment verification has started
--   * PRODUCTION leads are also protected when they have an application on file (genuine application retained)
--   * PRODUCTION leads with calls, follow-ups, counsellor notes, WhatsApp messages or status changes may be deleted, but only with p_confirm_activity = true
--     (the preview lists exactly what would be lost). TEST leads are deleted with their simulated activity.
--   * every selected lead must be inside the chosen data scope (PRODUCTION / TEST / ALL) — otherwise the request is refused, never silently widened
--   * ids that no longer exist are reported as already gone (idempotent repeats); protected ids make the whole request fail, nothing is partially deleted
--   * the audit entry holds counts, method, scope and the optional reason only — no names, numbers or e-mail addresses

-- ───────────────────────── eligibility ─────────────────────────
create or replace function public._lead_delete_classify(p_ids uuid[], p_scope text)
returns table (lead_id uuid, lead_code text, full_name text, assigned_to uuid, import_batch_id uuid, is_test boolean, verdict text, reasons text[], activity text[])
language sql stable security definer set search_path = public as $$
  select l.id, l.lead_code, l.full_name, l.assigned_to, l.import_batch_id, l.is_synthetic,
    case when not public._scope_ok(l.is_synthetic, p_scope) then 'OUT_OF_SCOPE'
         when cardinality(h.hard) > 0 then 'PROTECTED' else 'DELETE' end,
    case when not public._scope_ok(l.is_synthetic, p_scope) then array['outside the selected data scope (' || case when l.is_synthetic then 'test' else 'production' end || ' lead)']
         else h.hard end,
    h.act
  from public.leads l
  cross join lateral (select
      array_remove(array[
        case when l.admission_confirmed_at is not null or exists (select 1 from public.admissions a where a.lead_id = l.id) then 'has an admission record' end,
        case when exists (select 1 from public.applications ap where ap.lead_id = l.id and ap.fee_status <> 'NOT_STARTED') then 'has payment / fee verification on its application' end,
        case when not l.is_synthetic and (l.application_submitted_at is not null or exists (select 1 from public.applications ap where ap.lead_id = l.id)) then 'has an application on file' end
      ], null) as hard,
      array_remove(array[
        case when exists (select 1 from public.call_logs c where c.lead_id = l.id) then 'recorded calls' end,
        case when exists (select 1 from public.follow_ups f where f.lead_id = l.id) then 'follow-ups' end,
        case when exists (select 1 from public.lead_notes n where n.lead_id = l.id and n.body not like 'Import remark:%') then 'counsellor notes' end,
        case when exists (select 1 from public.whatsapp_messages m where m.lead_id = l.id) then 'WhatsApp communication' end,
        case when exists (select 1 from public.lead_status_history s where s.lead_id = l.id and s.previous_stage is not null and coalesce(s.note, '') not like 'Status set by bulk import%') then 'status changes' end
      ], null) as act) h
  where l.id = any (p_ids) and l.deleted_at is null
$$;

create or replace function public._lead_delete_scope(p_scope text) returns text
language sql immutable set search_path = public as $$
  select case upper(coalesce(nullif(trim(p_scope), ''), 'PRODUCTION')) when 'PRODUCTION' then 'PRODUCTION' when 'TEST' then 'TEST' when 'ALL' then 'ALL'
         else null end
$$;

-- ───────────────────────── preview (read-only) ─────────────────────────
create or replace function public.crm_lead_delete_preview(p_lead_ids uuid[], p_scope text default 'PRODUCTION') returns jsonb
language plpgsql security definer set search_path = public as $$   -- volatile only because it uses a transaction-local scratch table; it changes no data
declare ids uuid[]; sc text := public._lead_delete_scope(p_scope); elig uuid[]; found integer; act_n integer;
begin
  perform public._require_admin();
  if sc is null then raise exception 'Unknown data scope' using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_lead_ids, '{}')) x;
  if cardinality(ids) = 0 then raise exception 'Select at least one lead' using errcode = 'P0001'; end if;
  if cardinality(ids) > 2000 then raise exception 'Select at most 2000 leads at a time' using errcode = 'P0001'; end if;
  create temporary table if not exists _ld_prev (lead_id uuid, lead_code text, full_name text, assigned_to uuid, import_batch_id uuid, is_test boolean, verdict text, reasons text[], activity text[]) on commit drop;
  delete from _ld_prev;
  insert into _ld_prev select * from public._lead_delete_classify(ids, sc);
  select coalesce(array_agg(lead_id order by lead_code), '{}') into elig from _ld_prev where verdict = 'DELETE';
  select count(*) into found from _ld_prev;
  select count(*) into act_n from _ld_prev where verdict = 'DELETE' and not is_test and cardinality(activity) > 0;
  return jsonb_build_object(
    'selected', cardinality(ids), 'found', found, 'not_found', cardinality(ids) - found,
    'eligible', cardinality(elig), 'eligible_ids', to_jsonb(elig),
    'protected', (select count(*) from _ld_prev where verdict = 'PROTECTED'),
    'out_of_scope', (select count(*) from _ld_prev where verdict = 'OUT_OF_SCOPE'),
    'protected_leads', (select coalesce(jsonb_agg(jsonb_build_object('lead_code', lead_code, 'full_name', full_name, 'reasons', reasons) order by lead_code), '[]'::jsonb)
                          from (select * from _ld_prev where verdict <> 'DELETE' order by lead_code limit 100) q),
    'activity_leads', act_n,
    'requires_activity_confirmation', act_n > 0,
    'activity_summary', (select coalesce(jsonb_agg(jsonb_build_object('lead_code', lead_code, 'full_name', full_name, 'has', activity) order by lead_code), '[]'::jsonb)
                          from (select * from _ld_prev where verdict = 'DELETE' and not is_test and cardinality(activity) > 0 order by lead_code limit 100) q),
    'test_leads', (select count(*) from _ld_prev where verdict = 'DELETE' and is_test),
    'counsellors_affected', (select coalesce(jsonb_agg(jsonb_build_object('full_name', p.full_name, 'leads', c.n) order by p.full_name), '[]'::jsonb)
                              from (select assigned_to, count(*) n from _ld_prev where verdict = 'DELETE' and assigned_to is not null group by 1) c join public.user_profiles p on p.id = c.assigned_to),
    'unassigned', (select count(*) from _ld_prev where verdict = 'DELETE' and assigned_to is null),
    'import_batches_affected', (select count(distinct import_batch_id) from _ld_prev where verdict = 'DELETE' and import_batch_id is not null),
    'will_delete', public._import_cleanup_dependents(elig, 0),
    'scope', sc);
end $$;

-- ───────────────────────── execute (one transaction, fails closed) ─────────────────────────
create or replace function public.crm_lead_delete_execute(p_lead_ids uuid[], p_scope text default 'PRODUCTION', p_phrase text default null,
                                                           p_confirm_activity boolean default false, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public._require_admin(); sc text := public._lead_delete_scope(p_scope); ids uuid[]; found uuid[]; matched uuid[]; method text;
  gone integer; n integer := 0; bad integer; act_n integer; per jsonb; el jsonb; left_n integer; status_ text; pre jsonb; results jsonb := '[]'::jsonb; reason text := nullif(left(trim(coalesce(p_reason, '')), 300), '');
begin
  if sc is null then raise exception 'Unknown data scope' using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(coalesce(p_lead_ids, '{}')) x;
  if cardinality(ids) = 0 then raise exception 'Select at least one lead' using errcode = 'P0001'; end if;
  if cardinality(ids) > 500 then raise exception 'Delete at most 500 leads per request' using errcode = 'P0001'; end if;
  method := case when cardinality(ids) = 1 then 'SINGLE' else 'BULK' end;
  if p_phrase is distinct from 'DELETE LEADS' and not (method = 'SINGLE' and p_phrase is not distinct from 'DELETE LEAD') then
    raise exception 'Type % exactly to confirm', case when method = 'SINGLE' then 'DELETE LEAD' else 'DELETE LEADS' end using errcode = 'P0001';
  end if;
  -- lock first (deterministic order) so a concurrent call log / admission either commits before we classify or waits until we finish
  perform 1 from public.leads where id = any (ids) and deleted_at is null order by id for update;
  create temporary table if not exists _ld_exec (lead_id uuid, lead_code text, full_name text, assigned_to uuid, import_batch_id uuid, is_test boolean, verdict text, reasons text[], activity text[]) on commit drop;
  delete from _ld_exec;
  insert into _ld_exec select * from public._lead_delete_classify(ids, sc);
  select coalesce(array_agg(lead_id), '{}') into found from _ld_exec;
  gone := cardinality(ids) - cardinality(found);
  if cardinality(found) = 0 then
    return jsonb_build_object('deleted', 0, 'already_gone', gone, 'already_deleted', true, 'method', method);          -- idempotent repeat
  end if;
  select count(*) into bad from _ld_exec where verdict <> 'DELETE';
  if bad > 0 then
    raise exception '% of the selected leads are protected or outside the selected data scope. Nothing was deleted — review the preview again.', bad using errcode = 'P0001';
  end if;
  select count(*) into act_n from _ld_exec where not is_test and cardinality(activity) > 0;
  if act_n > 0 and not coalesce(p_confirm_activity, false) then
    raise exception '% production lead(s) have calls, follow-ups, notes, messages or status changes. Confirm that this activity may be permanently deleted.', act_n using errcode = 'P0001';
  end if;

  pre := public._import_cleanup_dependents(found, 0);
  select coalesce(jsonb_agg(jsonb_build_object('b', bb, 'n', cnt)), '[]'::jsonb) into per from (select import_batch_id bb, count(*) cnt from _ld_exec where import_batch_id is not null group by 1) q;
  select coalesce(array_agg(distinct x), '{}') into matched from (
    select matched_lead_id x from public.duplicate_candidates where lead_id = any (found) and not (matched_lead_id = any (found))
    union select lead_id from public.duplicate_candidates where matched_lead_id = any (found) and not (lead_id = any (found))) q;

  perform set_config('app.maintenance', 'on', true);                         -- append-only history tables may be removed by this maintenance RPC only
  delete from public.whatsapp_messages where lead_id = any (found);
  delete from public.whatsapp_conversations where lead_id = any (found);
  delete from public.webhook_events where lead_id = any (found);            -- raw payloads of this student's enquiries
  delete from public.leads where id = any (found);                           -- enquiries, assignments, history, calls, follow-ups, notes, notifications, duplicates, consent cascade
  get diagnostics n = row_count;
  update public.leads l set needs_review = exists (select 1 from public.duplicate_candidates d where d.status = 'OPEN' and (d.lead_id = l.id or d.matched_lead_id = l.id))
   where l.id = any (matched);

  -- Import history: keep the batch, keep the originally imported counts, record what was removed and what remains (cumulative, never double counted).
  for el in select * from jsonb_array_elements(per) loop
    select count(*) into left_n from public.leads where import_batch_id = (el ->> 'b')::uuid and deleted_at is null;
    status_ := case when left_n = 0 then 'CLEANED_UP' else 'PARTIALLY_CLEANED' end;
    update public.import_batches set cleanup_status = status_, cleaned_at = now(), cleaned_by = actor, updated_at = now(),
        cleanup_summary = coalesce(cleanup_summary, '{}'::jsonb) || jsonb_build_object(
          'leads_deleted', coalesce((cleanup_summary ->> 'leads_deleted')::int, 0) + (el ->> 'n')::int,
          'manually_deleted', coalesce((cleanup_summary ->> 'manually_deleted')::int, 0) + (el ->> 'n')::int,
          'leads_remaining', left_n),
        test_cleaned_at = case when is_test and status_ = 'CLEANED_UP' then now() else test_cleaned_at end,
        test_cleaned_by = case when is_test and status_ = 'CLEANED_UP' then actor else test_cleaned_by end
      where id = (el ->> 'b')::uuid;
    results := results || jsonb_build_object('id', el ->> 'b', 'cleanup_status', status_, 'leads_remaining', left_n, 'deleted_now', (el ->> 'n')::int);
  end loop;

  perform public._audit(actor, 'LEADS_DELETED', 'lead', null, jsonb_build_object(
    'method', method, 'scope', sc, 'deleted', n, 'protected', 0, 'already_gone', gone, 'activity_confirmed', act_n > 0, 'reason', reason,
    'import_batches', (select coalesce(jsonb_agg(b.batch_code order by b.batch_code), '[]'::jsonb) from public.import_batches b where b.id in (select (x ->> 'b')::uuid from jsonb_array_elements(per) x)),
    'removed', pre));
  return jsonb_build_object('deleted', n, 'already_gone', gone, 'method', method, 'removed', pre, 'batches', results);
end $$;

create or replace function public.crm_schema_compat() returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog as $$
declare
  m13 constant text := '0013_fix_scoped_dashboard_functions.sql'; m14 constant text := '0014_import_batch_management.sql'; m15 constant text := '0015_test_scope_and_import_cleanup_consistency.sql'; m16 constant text := '0016_unrestricted_lead_distribution.sql'; m17 constant text := '0017_manual_and_bulk_lead_deletion.sql';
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
    ['crm_lead_delete_preview','p_lead_ids uuid[], p_scope text', m17], ['crm_lead_delete_execute','p_lead_ids uuid[], p_scope text, p_phrase text, p_confirm_activity boolean, p_reason text', m17]];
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
  return jsonb_build_object('ok', jsonb_array_length(missing) = 0, 'required_migration', m13, 'latest_migration', m17, 'missing', missing, 'checked_at', now());
end $$;

-- ───────────────────────── grants ─────────────────────────
revoke execute on function public._lead_delete_classify(uuid[], text), public._lead_delete_scope(text), public.crm_lead_delete_preview(uuid[], text),
  public.crm_lead_delete_execute(uuid[], text, text, boolean, text), public.crm_schema_compat() from public, anon, authenticated, service_role;
grant execute on function public.crm_lead_delete_preview(uuid[], text), public.crm_lead_delete_execute(uuid[], text, text, boolean, text), public.crm_schema_compat() to authenticated;
-- _lead_delete_scope is a pure helper used inside the SECURITY DEFINER functions above; _lead_delete_classify is internal and never exposed.

notify pgrst, 'reload schema';
