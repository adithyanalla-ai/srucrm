-- 0011_bulk_lead_import.sql
-- Secure, resumable bulk lead import (Excel / CSV). Additive only: no earlier migration is modified, nothing is dropped,
-- no data is deleted. Safe to re-run.
--
-- Design
--   * Rows are STAGED in import_rows (private: RLS on, no policies, no client grants). Every read and write goes through
--     SECURITY DEFINER functions that call _require_admin(), so counsellors and anonymous callers can never reach staged data.
--   * Processing runs in small bounded chunks (default 100 rows per call). Every row runs in its own sub-transaction and
--     reuses the existing ingestion core (_ingest_core) with a deterministic external_id ("import:<batch>:<row>"), so a
--     retried / replayed chunk can never create a second lead or a second enquiry event.
--   * Existing leads are never reassigned, re-staged or overwritten; matched leads only get an extra enquiry and blank
--     fields filled in (the core's existing behaviour). The original acquisition source is never changed.
--   * Staged PII is cleared as soon as a row succeeds; the remainder is scrubbed after the retention window
--     (import_batches.purge_after, 30 days) by crm_import_purge(), scheduled with Supabase pg_cron when available.
--   * Nothing here sends a message, e-mail or call. Importing is not consent to market to anyone.

-- ───────────────────────── additive columns (no new lead metadata table; a single jsonb profile) ─────────────────────────
create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  batch_code text not null unique,
  file_name text not null,
  file_type text not null check (file_type in ('xlsx', 'csv')),
  file_size integer not null default 0,
  sheet_name text,
  headers jsonb not null default '[]',
  mapping jsonb not null default '{}',
  source_category text not null default 'Bulk Import',
  campaign_name text,
  admission_year integer not null default 2027 check (admission_year between 2000 and 2100),
  duplicate_mode text not null default 'MATCH' check (duplicate_mode in ('MATCH', 'SKIP')),
  assignment_mode text not null default 'NONE' check (assignment_mode in ('NONE', 'SINGLE', 'AUTO', 'COLUMN')),
  assign_to uuid references public.user_profiles(id) on delete set null,
  consent_confirmed boolean not null default false,
  status text not null default 'UPLOADED'
    check (status in ('UPLOADED', 'VALIDATED', 'PROCESSING', 'COMPLETED', 'COMPLETED_WITH_ERRORS', 'FAILED')),
  total_rows integer not null default 0,
  invalid_rows integer not null default 0,
  existing_rows integer not null default 0,
  review_rows integer not null default 0,
  in_file_dup_rows integer not null default 0,
  processed_rows integer not null default 0,
  created_count integer not null default 0,
  repeat_count integer not null default 0,
  matched_leads integer not null default 0,
  skipped_count integer not null default 0,
  review_count integer not null default 0,
  failed_count integer not null default 0,
  assigned_count integer not null default 0,
  uploaded_by uuid references public.user_profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  purge_after timestamptz
);
create index if not exists import_batches_created_idx on public.import_batches (created_at desc);

create table if not exists public.import_rows (
  batch_id uuid not null references public.import_batches(id) on delete cascade,
  row_no integer not null,
  raw jsonb not null default '[]',                -- original cell values (cleared when the row succeeds / is purged)
  data jsonb not null default '{}',               -- normalised values (cleared when the row succeeds / is purged)
  status text not null default 'PENDING' check (status in ('PENDING', 'VALID', 'INVALID', 'DONE', 'SKIPPED', 'FAILED')),
  errors jsonb not null default '[]',
  warnings jsonb not null default '[]',
  match_kind text check (match_kind in ('NEW', 'EXISTING', 'REVIEW')),
  existing_lead_id uuid,
  in_file_dup_of integer,
  assignee_id uuid,
  result text check (result in ('NEW', 'MATCHED', 'SKIPPED_EXISTING', 'SKIPPED_IN_FILE', 'FAILED')),
  flagged boolean not null default false,         -- new lead sent to Duplicate Review
  assigned boolean not null default false,
  lead_id uuid,
  lead_code text,
  error text,
  attempts integer not null default 0,
  processed_at timestamptz,
  primary key (batch_id, row_no)
);
create index if not exists import_rows_status_idx on public.import_rows (batch_id, status, row_no);

alter table public.leads add column if not exists profile jsonb not null default '{}';
alter table public.leads add column if not exists source_detail text;
alter table public.leads add column if not exists import_batch_id uuid references public.import_batches(id) on delete set null;
alter table public.lead_enquiries add column if not exists source_detail text;
alter table public.lead_enquiries add column if not exists import_batch_id uuid references public.import_batches(id) on delete set null;
create index if not exists leads_import_batch_idx on public.leads (import_batch_id) where import_batch_id is not null;
create index if not exists lead_enquiries_import_batch_idx on public.lead_enquiries (import_batch_id) where import_batch_id is not null;

-- RLS: batches readable by admins only (history page + realtime progress); staged rows are not readable by any client role.
alter table public.import_batches enable row level security;
alter table public.import_rows enable row level security;
drop policy if exists import_batches_admin_read on public.import_batches;
create policy import_batches_admin_read on public.import_batches for select to authenticated using (public.is_admin());
revoke all on public.import_batches, public.import_rows from public, anon, authenticated;
grant select on public.import_batches to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.import_batches;
exception when duplicate_object then null; when undefined_object then null;
end $$;

-- ───────────────────────── helpers (internal, not granted) ─────────────────────────
create or replace function public._import_recount(p_batch uuid) returns void
language sql security definer set search_path = public as $$
  update public.import_batches b set
    total_rows = s.total, invalid_rows = s.invalid, existing_rows = s.existing, review_rows = s.review, in_file_dup_rows = s.dups,
    processed_rows = s.processed, created_count = s.created, repeat_count = s.repeats, matched_leads = s.matched,
    skipped_count = s.skipped, review_count = s.flagged, failed_count = s.failed, assigned_count = s.assigned, updated_at = now()
  from (
    select count(*)::int as total,
           count(*) filter (where status = 'INVALID')::int as invalid,
           count(*) filter (where match_kind = 'EXISTING' and status <> 'INVALID')::int as existing,
           count(*) filter (where match_kind = 'REVIEW' and status <> 'INVALID')::int as review,
           count(*) filter (where in_file_dup_of is not null and status <> 'INVALID')::int as dups,
           count(*) filter (where status in ('DONE', 'SKIPPED', 'FAILED'))::int as processed,
           count(*) filter (where result = 'NEW')::int as created,
           count(*) filter (where result = 'MATCHED')::int as repeats,
           count(distinct lead_id) filter (where result = 'MATCHED')::int as matched,
           count(*) filter (where status = 'SKIPPED')::int as skipped,
           count(*) filter (where flagged)::int as flagged,
           count(*) filter (where status = 'FAILED')::int as failed,
           count(*) filter (where assigned)::int as assigned
      from public.import_rows where batch_id = p_batch
  ) s
  where b.id = p_batch;
$$;

-- Mirrors the matching rules of _ingest_core so the validation preview tells the truth about what processing will do:
--   EXISTING = same mobile/e-mail and a similar name (becomes a repeat enquiry)
--   REVIEW   = shared mobile/e-mail but a different name (parent / sibling phone: imported as a NEW lead flagged for review, never merged)
create or replace function public._import_classify(p_mobile text, p_email text, p_name text, p_year integer) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare cand record; review_with uuid; mob text := public._norm_mobile(p_mobile); em text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  if mob is not null then
    for cand in select id, full_name from public.leads l where l.mobile = mob and l.admission_year = p_year and l.deleted_at is null order by l.created_at loop
      if public._names_alike(p_name, cand.full_name) then return jsonb_build_object('kind', 'EXISTING', 'lead_id', cand.id); end if;
      if review_with is null then review_with := cand.id; end if;
    end loop;
  end if;
  if em is not null then
    for cand in select id, full_name from public.leads l where lower(l.email) = em and l.admission_year = p_year and l.deleted_at is null order by l.created_at loop
      if public._names_alike(p_name, cand.full_name) then return jsonb_build_object('kind', 'EXISTING', 'lead_id', cand.id); end if;
      if review_with is null then review_with := cand.id; end if;
    end loop;
  end if;
  if review_with is not null then return jsonb_build_object('kind', 'REVIEW', 'lead_id', review_with); end if;
  return jsonb_build_object('kind', 'NEW');
end $$;

-- Fair distribution: the available counsellor with the fewest leads today who is still under their daily capacity.
create or replace function public._import_pick_counsellor() returns uuid
language sql stable security definer set search_path = public as $$
  select p.id from public.user_profiles p
   where p.role = 'COUNSELLOR' and p.is_active and p.is_available
     and (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= public._ist_day_start()) < p.daily_capacity
   order by (select count(*) from public.lead_assignments a where a.assigned_to = p.id and a.assigned_at >= public._ist_day_start()),
            (select max(a.assigned_at) from public.lead_assignments a where a.assigned_to = p.id) nulls first, p.id
   limit 1
$$;

-- ───────────────────────── admin API ─────────────────────────
create or replace function public.crm_import_create_batch(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); bid uuid := gen_random_uuid();
begin
  insert into public.import_batches (id, batch_code, file_name, file_type, file_size, sheet_name, headers, uploaded_by)
  values (bid, 'IMP-' || to_char(now() at time zone 'Asia/Kolkata', 'YYMMDD') || '-' || upper(substr(replace(bid::text, '-', ''), 1, 5)),
          left(coalesce(nullif(p ->> 'file_name', ''), 'import'), 200), p ->> 'file_type', coalesce((p ->> 'file_size')::int, 0),
          left(p ->> 'sheet_name', 120), coalesce(p -> 'headers', '[]'), actor);
  perform public._audit(actor, 'IMPORT_BATCH_CREATED', 'import_batch', bid::text, jsonb_build_object('file_type', p ->> 'file_type'));
  return bid;
end $$;

create or replace function public.crm_import_stage_raw(p_batch uuid, p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  perform public._require_admin();
  if not exists (select 1 from public.import_batches where id = p_batch and status = 'UPLOADED') then
    raise exception 'This import can no longer receive rows' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'Too many rows in one call' using errcode = 'P0001'; end if;
  insert into public.import_rows (batch_id, row_no, raw)
  select p_batch, (x ->> 'row_no')::int, coalesce(x -> 'raw', '[]') from jsonb_array_elements(p_rows) x
  on conflict (batch_id, row_no) do nothing;
  get diagnostics n = row_count;
  perform public._import_recount(p_batch);
  return n;
end $$;

create or replace function public.crm_import_configure(p_batch uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.import_batches%rowtype; src text; dm text; am text; at_id uuid;
begin
  perform public._require_admin();
  select * into b from public.import_batches where id = p_batch for update;
  if not found then raise exception 'Import not found' using errcode = 'P0001'; end if;
  if b.status not in ('UPLOADED', 'VALIDATED') then raise exception 'This import has already started and can no longer be reconfigured' using errcode = 'P0001'; end if;
  src := coalesce(nullif(trim(p ->> 'source_category'), ''), 'Bulk Import');
  if src not in ('Educational Expo', 'College Visit', 'Offline Enquiry', 'Telecalling Database', 'Referral', 'Bulk Import', 'Other') then
    raise exception 'Unknown import source category' using errcode = 'P0001';
  end if;
  dm := coalesce(p ->> 'duplicate_mode', 'MATCH');
  am := coalesce(p ->> 'assignment_mode', 'NONE');
  if dm not in ('MATCH', 'SKIP') then raise exception 'Unknown duplicate mode' using errcode = 'P0001'; end if;
  if am not in ('NONE', 'SINGLE', 'AUTO', 'COLUMN') then raise exception 'Unknown assignment mode' using errcode = 'P0001'; end if;
  at_id := nullif(p ->> 'assign_to', '')::uuid;
  if am = 'SINGLE' and not exists (select 1 from public.user_profiles where id = at_id and role = 'COUNSELLOR' and is_active) then
    raise exception 'Choose an active counsellor to assign the new leads to' using errcode = 'P0001';
  end if;
  update public.import_batches set
    mapping = coalesce(p -> 'mapping', mapping), source_category = src,
    campaign_name = left(nullif(trim(p ->> 'campaign_name'), ''), 200),
    admission_year = coalesce(nullif(p ->> 'admission_year', '')::int, 2027),
    duplicate_mode = dm, assignment_mode = am, assign_to = case when am = 'SINGLE' then at_id end,
    consent_confirmed = coalesce((p ->> 'consent_confirmed')::boolean, false),
    status = 'UPLOADED', updated_at = now()
  where id = p_batch;
  -- changing the mapping / options invalidates earlier validation; rows that already ran are never touched
  update public.import_rows set status = 'PENDING', data = '{}', errors = '[]', warnings = '[]', match_kind = null, existing_lead_id = null,
         in_file_dup_of = null, assignee_id = null
   where batch_id = p_batch and status in ('VALID', 'INVALID', 'PENDING');
  perform public._import_recount(p_batch);
  return jsonb_build_object('ok', true);
end $$;

-- One page of staged rows for validation / reports. Keyset pagination on row_no. Admin only.
create or replace function public.crm_import_rows_page(p_batch uuid, p_after integer default 0, p_limit integer default 500,
                                                       p_filter text default null, p_raw boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare out jsonb;
begin
  perform public._require_admin();
  p_limit := least(greatest(coalesce(p_limit, 500), 1), 2000);
  select coalesce(jsonb_agg(row_to_json(t) order by t.row_no), '[]'::jsonb) into out from (
    select r.row_no, case when p_raw then r.raw end as raw, case when p_raw then r.data end as data, r.status, r.errors, r.warnings, r.match_kind,
           r.in_file_dup_of, r.result, r.flagged, r.assigned, r.lead_code, r.error, r.attempts
      from public.import_rows r
     where r.batch_id = p_batch and r.row_no > coalesce(p_after, 0)
       and (p_filter is null
            or (p_filter = 'PENDING' and r.status = 'PENDING')
            or (p_filter = 'INVALID' and r.status = 'INVALID')
            or (p_filter = 'FAILED' and r.status = 'FAILED')
            or (p_filter = 'EXISTING' and r.match_kind = 'EXISTING' and r.status <> 'INVALID')
            or (p_filter = 'REVIEW' and (r.match_kind = 'REVIEW' or r.flagged) and r.status <> 'INVALID')
            or (p_filter = 'DUPLICATE' and r.in_file_dup_of is not null and r.status <> 'INVALID')
            or (p_filter = 'ATTENTION' and (r.status in ('INVALID', 'FAILED') or r.match_kind <> 'NEW' or r.in_file_dup_of is not null or r.flagged or jsonb_array_length(r.warnings) > 0)))
     order by r.row_no limit p_limit
  ) t;
  return out;
end $$;

-- Stores the normalised form of rows (computed server-side from the raw cells + mapping) and classifies them.
create or replace function public.crm_import_apply_validation(p_batch uuid, p_rows jsonb) returns integer
language plpgsql security definer set search_path = public, extensions as $$
declare b public.import_batches%rowtype; x record; d jsonb; errs jsonb; warns jsonb; cls jsonb; aid uuid; n integer := 0; a text; cnt integer;
begin
  perform public._require_admin();
  select * into b from public.import_batches where id = p_batch for update;
  if not found or b.status not in ('UPLOADED', 'VALIDATED') then raise exception 'This import can no longer be validated' using errcode = 'P0001'; end if;
  if jsonb_array_length(p_rows) > 1000 then raise exception 'Too many rows in one call' using errcode = 'P0001'; end if;
  for x in select * from jsonb_to_recordset(p_rows) as t(row_no int, data jsonb, errors jsonb, warnings jsonb) loop
    d := coalesce(x.data, '{}'); errs := coalesce(x.errors, '[]'); warns := coalesce(x.warnings, '[]'); cls := null; aid := null;
    if jsonb_array_length(errs) = 0 then
      cls := public._import_classify(d ->> 'mobile', d ->> 'email', d ->> 'full_name', b.admission_year);
      a := nullif(trim(coalesce(d ->> 'assignee', '')), '');
      if b.assignment_mode = 'COLUMN' and a is not null then
        select count(*), min(id::text)::uuid into cnt, aid from public.user_profiles p
         where p.role = 'COUNSELLOR' and p.is_active and (lower(p.email) = lower(a) or lower(p.full_name) = lower(a));
        if cnt <> 1 then
          aid := null;
          warns := warns || to_jsonb(case when cnt = 0 then 'Assigned Counsellor not found or inactive: the lead will stay unassigned'
                                          else 'Assigned Counsellor matches more than one person: the lead will stay unassigned' end);
        end if;
      end if;
    end if;
    update public.import_rows set data = d, errors = errs, warnings = warns,
           status = case when jsonb_array_length(errs) = 0 then 'VALID' else 'INVALID' end,
           match_kind = cls ->> 'kind', existing_lead_id = nullif(cls ->> 'lead_id', '')::uuid, assignee_id = aid
     where batch_id = p_batch and row_no = x.row_no and status in ('PENDING', 'VALID', 'INVALID');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.crm_import_finalize_validation(p_batch uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.import_batches%rowtype;
begin
  perform public._require_admin();
  select * into b from public.import_batches where id = p_batch for update;
  if not found or b.status not in ('UPLOADED', 'VALIDATED') then raise exception 'This import can no longer be validated' using errcode = 'P0001'; end if;
  if exists (select 1 from public.import_rows where batch_id = p_batch and status = 'PENDING') then
    raise exception 'Some rows have not been validated yet' using errcode = 'P0001';
  end if;
  update public.import_rows set in_file_dup_of = null where batch_id = p_batch and status = 'VALID';
  with k as (select row_no, coalesce(data ->> 'mobile', lower(data ->> 'email')) as key from public.import_rows where batch_id = p_batch and status = 'VALID'),
       f as (select key, min(row_no) as first_row from k where key is not null group by key)
  update public.import_rows r set in_file_dup_of = f.first_row from k join f on f.key = k.key
   where r.batch_id = p_batch and r.row_no = k.row_no and k.row_no <> f.first_row;
  update public.import_batches set status = 'VALIDATED', updated_at = now() where id = p_batch;
  perform public._import_recount(p_batch);
  return (select to_jsonb(x) from (select id, status, total_rows, invalid_rows, existing_rows, review_rows, in_file_dup_rows from public.import_batches where id = p_batch) x);
end $$;

-- Process one bounded chunk. Resumable and idempotent: call repeatedly until remaining = 0.
create or replace function public.crm_import_process_chunk(p_batch uuid, p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  actor uuid := public._require_admin();
  b public.import_batches%rowtype; r record; d jsonb; res jsonb; payload jsonb; ext text;
  lid uuid; lcode text; is_new boolean; v_flagged boolean; counsellor uuid; stg public.lead_stage; rk int;
  did int := 0; remaining int; was_dup boolean; warns jsonb; asg boolean; rec record;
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
        update public.leads set source_detail = b.source_category, import_batch_id = p_batch, profile = coalesce(d -> 'profile', '{}') where id = lid;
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
          counsellor := case b.assignment_mode when 'SINGLE' then b.assign_to when 'COLUMN' then r.assignee_id when 'AUTO' then public._import_pick_counsellor() end;
          if counsellor is not null then
            perform public._assign_one(lid, counsellor, actor, 'IMPORT', 'Assigned by bulk import ' || b.batch_code);
            delete from public.notifications where lead_id = lid and kind = 'LEAD_ASSIGNED';
            asg := true;
          elsif b.assignment_mode in ('AUTO', 'COLUMN') then
            warns := warns || to_jsonb('Left unassigned: ' || case when b.assignment_mode = 'AUTO' then 'no available counsellor under daily capacity' else 'no counsellor in the file' end);
          end if;
        exception when others then
          warns := warns || to_jsonb('Left unassigned: counsellor not active and available');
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

-- Retry ONLY the failed rows of a batch (bounded attempts). Rows that succeeded are never touched.
create or replace function public.crm_import_retry_failed(p_batch uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  perform public._require_admin();
  perform 1 from public.import_batches where id = p_batch and status in ('COMPLETED_WITH_ERRORS', 'PROCESSING') for update;
  if not found then raise exception 'There is nothing to retry for this import' using errcode = 'P0001'; end if;
  update public.import_rows set status = 'VALID', result = null, error = null where batch_id = p_batch and status = 'FAILED' and attempts < 5 and data <> '{}'::jsonb;
  get diagnostics n = row_count;
  if n > 0 then update public.import_batches set status = 'PROCESSING', completed_at = null, updated_at = now() where id = p_batch; end if;
  perform public._import_recount(p_batch);
  return n;
end $$;

-- Retention: scrub staged personal data once the retention window has passed (failed / invalid rows are kept until then so they can be corrected).
create or replace function public.crm_import_purge() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update public.import_rows r set raw = '[]', data = '{}', error = case when r.error is null then null else 'purged' end
   from public.import_batches b
   where r.batch_id = b.id and b.purge_after is not null and b.purge_after < now() and (r.raw <> '[]'::jsonb or r.data <> '{}'::jsonb);
  get diagnostics n = row_count;
  return n;
end $$;

-- ───────────────────────── privileges: explicit and minimal ─────────────────────────
revoke execute on function public._import_recount(uuid), public._import_classify(text, text, text, integer), public._import_pick_counsellor(),
  public.crm_import_create_batch(jsonb), public.crm_import_stage_raw(uuid, jsonb), public.crm_import_configure(uuid, jsonb),
  public.crm_import_rows_page(uuid, integer, integer, text, boolean), public.crm_import_apply_validation(uuid, jsonb),
  public.crm_import_finalize_validation(uuid), public.crm_import_process_chunk(uuid, integer), public.crm_import_retry_failed(uuid),
  public.crm_import_purge() from public, anon, authenticated, service_role;
grant execute on function public.crm_import_create_batch(jsonb), public.crm_import_stage_raw(uuid, jsonb), public.crm_import_configure(uuid, jsonb),
  public.crm_import_rows_page(uuid, integer, integer, text, boolean), public.crm_import_apply_validation(uuid, jsonb),
  public.crm_import_finalize_validation(uuid), public.crm_import_process_chunk(uuid, integer), public.crm_import_retry_failed(uuid) to authenticated;

-- Daily retention job on Supabase pg_cron (never Vercel Cron). Skipped with a warning when pg_cron is not enabled.
do $$
declare j text;
begin
  if to_regnamespace('cron') is null then
    raise warning 'pg_cron is not enabled: import staging cleanup will not be scheduled until it is enabled and this migration is re-run';
    return;
  end if;
  for j in select jobname from cron.job where jobname = 'sru-crm-import-retention' loop perform cron.unschedule(j); end loop;
  perform cron.schedule('sru-crm-import-retention', '30 21 * * *', $c$select public.crm_import_purge()$c$);
end $$;
