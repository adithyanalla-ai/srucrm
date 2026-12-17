-- 0023 — Formspree mirror delivery status + advanced duplicate identification and review.   (ADDITIVE; safe to re-run)
--
-- A. DELIVERY STATUS: the website reports, per submission, whether the independent Formspree backup copy was delivered / failed / ambiguous.
--    The CRM is the primary store; this table only describes the secondary mirror. Only sanitised classes are stored (never payloads or personal data).
-- B. DUPLICATES — one central matching core (_ingest_core, used by Website, Meta, WhatsApp, Manual, Import and Application registration):
--      1. technical redelivery (same channel + submission id)            → idempotent no-op, never counted again
--      2. same student enquiring again (same contact + same name)        → repeat enquiry on the SAME lead (history kept, no new student)
--         a repeat of the same enquiry within 2 minutes (double submit)  → stored but flagged RAPID_REPEAT and excluded from enquiry statistics
--      3. shared contact + similar-but-not-same name (typo / variant)    → separate lead + HIGH_CONFIDENCE review item (never auto-merged)
--      4. shared contact + different name                                → separate lead + SHARED_CONTACT review item (parent / sibling phone)
--      5. several matching fields but different name                     → separate lead + AMBIGUOUS review item
--    Same name with different contact details is never flagged. Matching never crosses the production/test boundary.
-- C. REVIEW WORKFLOW: crm_duplicate_summary / _list / _detail / _decide with an audit trail, protected-record merge rules and no reappearance of
--    dismissed pairs unless a matching field changes.  Administrators only.

-- ───────────────────────── A. delivery status ─────────────────────────
create table if not exists public.lead_delivery_status (
  id uuid primary key default gen_random_uuid(),
  submission_id text not null,
  channel text not null check (channel in ('CRM', 'FORMSPREE')),
  status text not null check (status in ('PENDING', 'DELIVERED', 'FAILED', 'AMBIGUOUS')),
  attempts integer not null default 0,
  http_status integer,
  error_class text,            -- fixed vocabulary only (see crm_record_delivery)
  detail text,                 -- short sanitised note, never a response body
  via text,                    -- server | browser | retry | manual
  first_attempt_at timestamptz,
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  next_retry_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (submission_id, channel)
);
create index if not exists lead_delivery_status_state_idx on public.lead_delivery_status (channel, status, last_attempt_at desc);
alter table public.lead_delivery_status enable row level security;
drop policy if exists lead_delivery_status_read on public.lead_delivery_status;
create policy lead_delivery_status_read on public.lead_delivery_status for select to authenticated using (
  public.is_admin() or exists (select 1 from public.lead_enquiries e where e.external_id = submission_id and e.channel = 'WEBSITE' and public.can_access_lead(e.lead_id)));
revoke all on public.lead_delivery_status from public, anon, authenticated, service_role;
grant select on public.lead_delivery_status to authenticated;

-- Server-to-server (service role) report from the website. A DELIVERED row is never downgraded; attempts only grow.
create or replace function public.crm_record_delivery(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sid text := nullif(trim(coalesce(p ->> 'submission_id', '')), '');
  ch text := upper(coalesce(p ->> 'channel', ''));
  st text := upper(coalesce(p ->> 'status', ''));
  cls text := lower(coalesce(p ->> 'error_class', ''));
  via_ text := lower(coalesce(p ->> 'via', 'server'));
  det text := left(regexp_replace(coalesce(p ->> 'detail', ''), '[^A-Za-z0-9 _.:/-]', '', 'g'), 120);
  hs integer := nullif(p ->> 'http_status', '')::integer;
  cur public.lead_delivery_status%rowtype;
  att integer;
begin
  if sid is null or length(sid) < 8 or length(sid) > 100 then raise exception 'Invalid submission id' using errcode = 'P0001'; end if;
  if ch not in ('CRM', 'FORMSPREE') or st not in ('PENDING', 'DELIVERED', 'FAILED', 'AMBIGUOUS') then raise exception 'Invalid delivery report' using errcode = 'P0001'; end if;
  if cls not in ('', 'timeout', 'network', 'rejected', 'rate_limited', 'forbidden', 'not_found', 'server_error', 'invalid_response', 'misconfigured', 'unknown') then cls := 'unknown'; end if;
  if via_ not in ('server', 'browser', 'retry', 'manual') then via_ := 'server'; end if;
  if hs is not null and (hs < 100 or hs > 599) then hs := null; end if;
  select * into cur from public.lead_delivery_status where submission_id = sid and channel = ch for update;
  if not found then
    insert into public.lead_delivery_status (submission_id, channel, status, attempts, http_status, error_class, detail, via, first_attempt_at, last_attempt_at, delivered_at, next_retry_at)
    values (sid, ch, st, 1, hs, nullif(cls, ''), nullif(det, ''), via_, now(), now(), case when st = 'DELIVERED' then now() end,
            case when st = 'FAILED' then now() + interval '5 minutes' end);
    return jsonb_build_object('recorded', true, 'status', st);
  end if;
  if cur.status = 'DELIVERED' then return jsonb_build_object('recorded', false, 'status', cur.status); end if;   -- never downgrade a delivered copy
  att := cur.attempts + 1;
  update public.lead_delivery_status set
    status = st, attempts = att, http_status = hs, error_class = nullif(cls, ''), detail = nullif(det, ''), via = via_, last_attempt_at = now(),
    delivered_at = case when st = 'DELIVERED' then now() else delivered_at end,
    next_retry_at = case when st = 'FAILED' and att < 8 then now() + least(interval '6 hours', interval '5 minutes' * power(2, att - 1)) else null end,
    updated_at = now()
  where id = cur.id;
  return jsonb_build_object('recorded', true, 'status', st, 'attempts', att);
end $$;

-- Claim FAILED (definitely not delivered) mirrors that are due. AMBIGUOUS ones are NEVER retried automatically (a timeout may have succeeded).
-- Returns the stored submission so the retry job can re-send exactly the same record (same submission id).
create or replace function public.crm_claim_mirror_retries(p_limit integer default 25) returns table (submission_id text, attempts integer, payload jsonb)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with due as (
    select d.id from public.lead_delivery_status d
     where d.channel = 'FORMSPREE' and d.status = 'FAILED' and d.attempts < 8 and d.next_retry_at is not null and d.next_retry_at <= now()
       and exists (select 1 from public.webhook_events w where w.provider = 'WEBSITE' and w.external_event_id = d.submission_id)
     order by d.next_retry_at limit greatest(1, least(coalesce(p_limit, 25), 100)) for update skip locked),
  claimed as (update public.lead_delivery_status s set next_retry_at = now() + interval '10 minutes', updated_at = now() from due where s.id = due.id returning s.submission_id, s.attempts)
  select c.submission_id, c.attempts, (select w.payload from public.webhook_events w where w.provider = 'WEBSITE' and w.external_event_id = c.submission_id limit 1) from claimed c;
end $$;

-- Administrator overview for the Integrations screen.
create or replace function public.crm_delivery_overview(p_days integer default 14) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 14), 90)));
begin
  perform public._require_admin();
  return jsonb_build_object(
    'since', since,
    'website_enquiries', (select count(*) from public.lead_enquiries e where e.channel = 'WEBSITE' and e.external_id is not null and e.received_at >= since),
    -- CRM channel (primary store): processed = stored as a lead/enquiry; recovering = queued and being retried automatically; exhausted = needs attention
    'crm', jsonb_build_object(
      'processed', (select count(*) from public.webhook_events w where w.provider = 'WEBSITE' and w.status = 'PROCESSED' and w.received_at >= since),
      'recovering', (select count(*) from public.webhook_events w where w.provider = 'WEBSITE' and w.status in ('RECEIVED', 'PROCESSING', 'FAILED') and w.attempts < 48 and w.received_at >= since),
      'exhausted', (select count(*) from public.webhook_events w where w.provider = 'WEBSITE' and w.status = 'FAILED' and w.attempts >= 48 and w.received_at >= since)),
    'formspree', jsonb_build_object(
      'delivered', (select count(*) from public.lead_delivery_status where channel = 'FORMSPREE' and status = 'DELIVERED' and created_at >= since),
      'failed', (select count(*) from public.lead_delivery_status where channel = 'FORMSPREE' and status = 'FAILED' and created_at >= since),
      'ambiguous', (select count(*) from public.lead_delivery_status where channel = 'FORMSPREE' and status = 'AMBIGUOUS' and created_at >= since),
      'pending', (select count(*) from public.lead_delivery_status where channel = 'FORMSPREE' and status = 'PENDING' and created_at >= since),
      'unreported', (select count(*) from public.lead_enquiries e where e.channel = 'WEBSITE' and e.external_id is not null and e.received_at >= since
                       and not exists (select 1 from public.lead_delivery_status d where d.submission_id = e.external_id and d.channel = 'FORMSPREE'))),
    'recent_problems', coalesce((select jsonb_agg(x order by (x ->> 'last_attempt_at') desc) from (
        select jsonb_build_object('submission_id', d.submission_id, 'status', d.status, 'attempts', d.attempts, 'http_status', d.http_status, 'error_class', d.error_class,
                                  'detail', d.detail, 'last_attempt_at', d.last_attempt_at, 'next_retry_at', d.next_retry_at) x
          from public.lead_delivery_status d where d.channel = 'FORMSPREE' and d.status in ('FAILED', 'AMBIGUOUS') order by d.last_attempt_at desc limit 20) q), '[]'::jsonb));
end $$;

-- ───────────────────────── B. schema additions ─────────────────────────
alter table public.lead_enquiries add column if not exists enquiry_kind text not null default 'NEW';
do $$ begin
  alter table public.lead_enquiries add constraint lead_enquiries_kind_check check (enquiry_kind in ('NEW', 'REPEAT', 'RAPID_REPEAT'));
exception when duplicate_object then null; end $$;
do $$ begin
  perform set_config('app.maintenance', 'on', true);
  update public.lead_enquiries set enquiry_kind = 'REPEAT' where was_duplicate and enquiry_kind = 'NEW';
end $$;
create index if not exists lead_enquiries_kind_idx on public.lead_enquiries (enquiry_kind, received_at desc);

alter table public.leads add column if not exists merged_into uuid references public.leads(id) on delete set null;
alter table public.leads add column if not exists merged_at timestamptz;

alter table public.duplicate_candidates drop constraint if exists duplicate_candidates_status_check;
alter table public.duplicate_candidates add constraint duplicate_candidates_status_check check (status in ('OPEN', 'MERGED', 'DISMISSED', 'KEPT_SEPARATE', 'LINKED'));
alter table public.duplicate_candidates add column if not exists category text not null default 'AMBIGUOUS';
do $$ begin
  alter table public.duplicate_candidates add constraint duplicate_candidates_category_check check (category in ('HIGH_CONFIDENCE', 'SHARED_CONTACT', 'AMBIGUOUS'));
exception when duplicate_object then null; end $$;
alter table public.duplicate_candidates add column if not exists match_fields text[] not null default '{}';
alter table public.duplicate_candidates add column if not exists fingerprint text;
alter table public.duplicate_candidates add column if not exists decided_fingerprint text;
alter table public.duplicate_candidates add column if not exists decision_note text;
alter table public.duplicate_candidates add column if not exists shared_guardian boolean not null default false;
alter table public.duplicate_candidates add column if not exists snoozed_until timestamptz;
alter table public.duplicate_candidates add column if not exists reopened_at timestamptz;
alter table public.duplicate_candidates add column if not exists reopen_reason text;
alter table public.duplicate_candidates add column if not exists updated_at timestamptz not null default now();

-- Review audit trail (append-only).
create table if not exists public.duplicate_review_events (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid references public.duplicate_candidates(id) on delete set null,
  lead_id uuid,
  matched_lead_id uuid,
  action text not null,                 -- DETECTED | MERGED | LINKED | KEPT_SEPARATE | REVIEW_LATER | REOPENED | BLOCKED
  actor uuid references public.user_profiles(id) on delete set null,
  note text,
  snapshot jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists duplicate_review_events_candidate_idx on public.duplicate_review_events (candidate_id, created_at desc);
alter table public.duplicate_review_events enable row level security;
drop policy if exists duplicate_review_events_read on public.duplicate_review_events;
create policy duplicate_review_events_read on public.duplicate_review_events for select to authenticated using (public.is_admin());
revoke all on public.duplicate_review_events from public, anon, authenticated, service_role;
grant select on public.duplicate_review_events to authenticated;
drop trigger if exists trg_duplicate_review_events_immutable on public.duplicate_review_events;
create trigger trg_duplicate_review_events_immutable before update or delete on public.duplicate_review_events for each row execute function public.block_mutation();

-- ───────────────────────── matching helpers ─────────────────────────
create or replace function public._name_tokens(a text) returns text[]
language sql immutable as $$
  select coalesce(array(
    select t from unnest(string_to_array(trim(regexp_replace(lower(coalesce(a, '')), '[^[:alnum:]]+', ' ', 'g')), ' ')) with ordinality as x(t, i)
     where t <> '' and t <> all ('{mr,mrs,ms,shri,smt,kumari,dr}'::text[]) order by i), '{}'::text[])
$$;
create or replace function public._token_match(x text, y text) returns boolean
language sql immutable as $$ select x = y or (length(x) = 1 and y like x || '%') or (length(y) = 1 and x like y || '%') $$;

-- "Same student name": identical after normalisation, one name fully contained in the other ("Rahul" / "Rahul Kumar Sharma"), or initials ("Rahul K Sharma").
-- Deliberately NOT fuzzy: spelling variants are routed to administrator review instead of being attached automatically.
create or replace function public._names_alike(a text, b text) returns boolean
language plpgsql immutable as $$
declare ta text[] := public._name_tokens(a); tb text[] := public._name_tokens(b); s text[]; l text[]; t text;
begin
  if cardinality(ta) = 0 or cardinality(tb) = 0 then return true; end if;           -- nothing to contradict
  if cardinality(ta) <= cardinality(tb) then s := ta; l := tb; else s := tb; l := ta; end if;
  if cardinality(s) = 1 then return public._token_match(s[1], l[1]); end if;        -- a lone token must be the first name
  foreach t in array s loop
    if not exists (select 1 from unnest(l) u where public._token_match(t, u)) then return false; end if;
  end loop;
  return true;
end $$;

create or replace function public._dup_contact(p_lead uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(mobile, '') || '/' || coalesce(alternate_mobile, '') || '/' || coalesce(lower(email), '') from public.leads where id = p_lead
$$;
create or replace function public._dup_fingerprint(a uuid, b uuid, fields text[]) returns text
language sql stable security definer set search_path = public as $$
  select md5(coalesce((select string_agg(f, ',' order by f) from unnest(fields) f), '') || '|' || least(public._dup_contact(a), public._dup_contact(b)) || '|' || greatest(public._dup_contact(a), public._dup_contact(b)))
$$;

create or replace function public._refresh_needs_review(p_leads uuid[]) returns void
language sql security definer set search_path = public as $$
  update public.leads l set needs_review = exists (select 1 from public.duplicate_candidates d where d.status = 'OPEN' and (d.lead_id = l.id or d.matched_lead_id = l.id))
   where l.id = any (p_leads) and l.needs_review is distinct from exists (select 1 from public.duplicate_candidates d where d.status = 'OPEN' and (d.lead_id = l.id or d.matched_lead_id = l.id))
$$;

-- Create (or reopen) a review item. A pair that an administrator already decided stays closed unless a MATCHING field has changed.
create or replace function public._record_duplicate_candidate(p_new uuid, p_match uuid, p_reason text, p_category text, p_fields text[], p_score numeric) returns uuid
language plpgsql security definer set search_path = public as $$
declare fp text := public._dup_fingerprint(p_new, p_match, p_fields); d public.duplicate_candidates%rowtype; rid uuid;
begin
  select * into d from public.duplicate_candidates
   where least(lead_id, matched_lead_id) = least(p_new, p_match) and greatest(lead_id, matched_lead_id) = greatest(p_new, p_match) for update;
  if not found then
    insert into public.duplicate_candidates (lead_id, matched_lead_id, reason, score, category, match_fields, fingerprint)
    values (p_new, p_match, p_reason, p_score, p_category, coalesce(p_fields, '{}'), fp) returning id into rid;
    insert into public.duplicate_review_events (candidate_id, lead_id, matched_lead_id, action, snapshot)
    values (rid, p_new, p_match, 'DETECTED', jsonb_build_object('category', p_category, 'fields', p_fields, 'score', p_score));
    return rid;
  end if;
  if d.status in ('KEPT_SEPARATE', 'DISMISSED') and d.decided_fingerprint is distinct from fp then
    update public.duplicate_candidates set status = 'OPEN', fingerprint = fp, match_fields = coalesce(p_fields, '{}'), category = p_category, reason = p_reason, score = p_score,
           reopened_at = now(), reopen_reason = 'MATCHING_INFORMATION_CHANGED', snoozed_until = null, updated_at = now() where id = d.id;
    insert into public.duplicate_review_events (candidate_id, lead_id, matched_lead_id, action, note, snapshot)
    values (d.id, d.lead_id, d.matched_lead_id, 'REOPENED', 'Matching contact information changed after the earlier decision', jsonb_build_object('fields', p_fields));
  elsif d.status = 'OPEN' and d.fingerprint is distinct from fp then
    update public.duplicate_candidates set fingerprint = fp, match_fields = (select coalesce(array_agg(distinct x), '{}') from unnest(d.match_fields || coalesce(p_fields, '{}')) x), updated_at = now() where id = d.id;
  end if;
  return d.id;
end $$;

-- ───────────────────────── the central ingestion core ─────────────────────────
create or replace function public._ingest_core(p jsonb, p_actor uuid, p_allow_auto boolean)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  ch public.lead_source := (p ->> 'channel')::public.lead_source;
  acq public.lead_source := coalesce((p ->> 'acquisition_source')::public.lead_source, (p ->> 'channel')::public.lead_source);
  ext text := nullif(trim(coalesce(p ->> 'external_id', '')), '');
  mob text := public._norm_mobile(p ->> 'mobile');
  alt text := public._norm_mobile(p ->> 'alternate_mobile');
  em text := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  nm text := nullif(regexp_replace(trim(coalesce(p ->> 'full_name', '')), '\s+', ' ', 'g'), '');
  yr int := coalesce(nullif(p ->> 'admission_year', '')::int, 2027);
  prog text := nullif(trim(coalesce(p ->> 'programme', '')), '');
  recv timestamptz := coalesce(nullif(p ->> 'received_at', '')::timestamptz, now());
  consent boolean := coalesce((p ->> 'consent')::boolean, false);
  synth boolean := coalesce((p ->> 'is_synthetic')::boolean, false);
  cid uuid;
  m public.leads%rowtype;
  cand record;
  new_lead_id uuid;
  enq_id uuid;
  dup boolean := false;
  reason text;
  review_with uuid; review_reason text; review_fields text[]; review_score numeric; review_category text;
  sc numeric;
  kind text := 'NEW';
  label text;
  src_label text;
  assigned uuid;
  code text;
  prog_note text := '';
begin
  if mob is null and em is null and nm is null then
    raise exception 'A lead needs at least a name, a valid mobile number or an email' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('lead:' || coalesce(mob, em, ext, gen_random_uuid()::text), 0));

  -- 1) Technical redelivery (webhook retry, double forwarding): the same channel + external id is never processed — or counted — twice.
  if ext is not null then
    select e.lead_id into new_lead_id from public.lead_enquiries e where e.channel = ch and e.external_id = ext;
    if found then
      return jsonb_build_object('lead_id', new_lead_id, 'is_new', false, 'duplicate_event', true);
    end if;
  end if;

  cid := public._upsert_campaign(p, acq);
  src_label := case ch when 'META' then 'Meta Lead Ads' when 'WEBSITE' then 'the website' when 'WHATSAPP' then 'WhatsApp' when 'MANUAL' then 'a manual entry' else 'an import' end;

  -- 2) Candidates share a contact detail (primary or alternate mobile, e-mail), the admission year AND the data scope (production never matches test data).
  for cand in
    select l.id, l.full_name, array_remove(array[
             case when mob is not null and l.mobile = mob then 'MOBILE' end,
             case when (mob is not null and l.alternate_mobile = mob) or (alt is not null and (l.mobile = alt or l.alternate_mobile = alt)) then 'ALTERNATE_MOBILE' end,
             case when em is not null and lower(l.email) = em then 'EMAIL' end], null) as f
      from public.leads l
     where l.admission_year = yr and l.deleted_at is null and l.is_synthetic = synth
       and ((mob is not null and (l.mobile = mob or l.alternate_mobile = mob))
         or (alt is not null and (l.mobile = alt or l.alternate_mobile = alt))
         or (em is not null and lower(l.email) = em))
     order by (l.mobile = mob) desc nulls last, l.created_at
  loop
    if (ch = 'WHATSAPP' and 'MOBILE' = any (cand.f)) or public._names_alike(nm, cand.full_name) then
      select * into m from public.leads where id = cand.id;
      reason := cand.f[1];
      exit;
    end if;
    sc := coalesce(similarity(lower(coalesce(nm, '')), lower(coalesce(cand.full_name, ''))), 0);
    if review_with is null or cardinality(cand.f) > cardinality(review_fields) or (cardinality(cand.f) = cardinality(review_fields) and sc > review_score) then
      review_with := cand.id; review_fields := cand.f; review_score := sc;
    end if;
  end loop;

  if m.id is null and review_with is not null then
    review_reason := case when 'MOBILE' = any (review_fields) then 'SHARED_MOBILE_DIFFERENT_NAME' when 'EMAIL' = any (review_fields) then 'SHARED_EMAIL_DIFFERENT_NAME' else 'SHARED_ALTERNATE_MOBILE_DIFFERENT_NAME' end;
    review_category := case when review_score >= 0.6 then 'HIGH_CONFIDENCE' when cardinality(review_fields) >= 2 then 'AMBIGUOUS' else 'SHARED_CONTACT' end;
  end if;

  if m.id is not null then
    -- ── same student enquiring again: add a touchpoint, fill blanks, never overwrite the original acquisition source ──
    dup := true;
    -- A website enquiry identical to one received seconds ago (different submission id) is an accidental double submit: kept for the record, not counted.
    kind := case when ch = 'WEBSITE' and exists (
        select 1 from public.lead_enquiries e where e.lead_id = m.id and e.channel = ch and e.enquiry_kind <> 'RAPID_REPEAT'
           and coalesce(lower(e.programme_interest), '') = coalesce(lower(prog), '') and coalesce(e.enquiry_type, '') = coalesce(p ->> 'enquiry_type', '')
           and abs(extract(epoch from (recv - e.received_at))) <= 120) then 'RAPID_REPEAT' else 'REPEAT' end;
    if prog is not null and m.programme is not null and lower(prog) <> lower(m.programme) then prog_note := ' — new programme interest: ' || prog || ' (earlier: ' || m.programme || ')'; end if;
    update public.leads set
      latest_channel = ch, total_enquiries = total_enquiries + case when kind = 'RAPID_REPEAT' then 0 else 1 end,
      full_name = case when full_name like 'Unknown%' and nm is not null then nm else full_name end,
      email = coalesce(email, em),
      alternate_mobile = coalesce(alternate_mobile, alt, case when mobile is distinct from mob then mob end),
      state = coalesce(state, nullif(trim(coalesce(p ->> 'state', '')), '')),
      district = coalesce(district, nullif(trim(coalesce(p ->> 'district', '')), '')),
      qualification = coalesce(qualification, nullif(trim(coalesce(p ->> 'qualification', '')), '')),
      stream = coalesce(stream, nullif(trim(coalesce(p ->> 'stream', '')), '')),
      programme = coalesce(programme, prog),
      preferred_language = coalesce(preferred_language, nullif(trim(coalesce(p ->> 'preferred_language', '')), '')),
      campaign_id = coalesce(campaign_id, cid), campaign_name = coalesce(campaign_name, nullif(p ->> 'campaign_name', '')),
      ad_name = coalesce(ad_name, nullif(p ->> 'ad_name', '')),
      consent_given = consent_given or consent, consent_at = case when consent and not consent_given then now() else consent_at end,
      version = version + 1
    where id = m.id;
    new_lead_id := m.id; code := m.lead_code;
    insert into public.lead_enquiries (lead_id, channel, acquisition_source, platform, enquiry_type, external_id, campaign_id, campaign_name,
      adset_id, adset_name, ad_id, ad_name, form_id, page_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, referrer, page_url,
      programme_interest, was_duplicate, match_reason, enquiry_kind, received_at)
    values (m.id, ch, acq, nullif(p ->> 'platform', ''), nullif(p ->> 'enquiry_type', ''), ext, cid, nullif(p ->> 'campaign_name', ''),
      nullif(p ->> 'adset_id', ''), nullif(p ->> 'adset_name', ''), nullif(p ->> 'ad_id', ''), nullif(p ->> 'ad_name', ''), nullif(p ->> 'form_id', ''), nullif(p ->> 'page_id', ''),
      nullif(p ->> 'utm_source', ''), nullif(p ->> 'utm_medium', ''), nullif(p ->> 'utm_campaign', ''), nullif(p ->> 'utm_content', ''), nullif(p ->> 'utm_term', ''),
      nullif(p ->> 'referrer', ''), nullif(p ->> 'page_url', ''), prog, true, reason, kind, recv)
    returning id into enq_id;
    -- Consent given on a repeat enquiry is part of the student's consent history.
    if consent and nullif(p ->> 'consent_text', '') is not null then
      insert into public.consent_records (lead_id, channel, given, consent_text, consent_version)
        values (m.id, ch, true, nullif(p ->> 'consent_text', ''), nullif(p ->> 'consent_version', ''));
    end if;
    perform public._log_activity(m.id, p_actor, 'ENQUIRY_RECEIVED',
      case when kind = 'RAPID_REPEAT' then 'Same enquiry submitted again within 2 minutes via ' || src_label || ' (not counted as a new enquiry)'
           else 'Another enquiry received via ' || src_label || coalesce(' (' || nullif(p ->> 'enquiry_type', '') || ')', '') || ' — matched to this student by ' || lower(replace(reason, '_', ' ')) || prog_note end,
      jsonb_build_object('channel', ch, 'enquiry_id', enq_id, 'kind', kind));
    if kind <> 'RAPID_REPEAT' then
      if m.assigned_to is not null then
        perform public._notify(m.assigned_to, 'REENQUIRY', 'Existing lead enquired again', m.full_name || ' contacted via ' || src_label, m.id, '/counsellor/leads/' || m.id);
      else
        perform public._notify_admins('REENQUIRY', 'Unassigned lead enquired again', m.full_name || ' contacted via ' || src_label, m.id, '/admin/leads/' || m.id);
      end if;
    end if;
  else
    -- ── new student ──
    insert into public.leads (full_name, mobile, alternate_mobile, email, state, district, qualification, stream, programme, admission_year,
      preferred_language, acquisition_source, acquisition_platform, latest_channel, campaign_id, campaign_name, ad_name,
      consent_given, consent_at, priority, needs_review, is_synthetic, created_at)
    values (coalesce(nm, 'Unknown student'), mob, alt, em, nullif(trim(coalesce(p ->> 'state', '')), ''), nullif(trim(coalesce(p ->> 'district', '')), ''),
      nullif(trim(coalesce(p ->> 'qualification', '')), ''), nullif(trim(coalesce(p ->> 'stream', '')), ''), prog, yr,
      nullif(trim(coalesce(p ->> 'preferred_language', '')), ''), acq, nullif(lower(p ->> 'platform'), ''), ch, cid, nullif(p ->> 'campaign_name', ''), nullif(p ->> 'ad_name', ''),
      consent, case when consent then now() end, coalesce((p ->> 'priority')::public.lead_priority, 'MEDIUM'), review_with is not null,
      synth, recv)
    returning id, lead_code into new_lead_id, code;
    label := case acq when 'META' then 'Meta' else initcap(lower(acq::text)) end;
    insert into public.lead_enquiries (lead_id, channel, acquisition_source, platform, enquiry_type, external_id, campaign_id, campaign_name,
      adset_id, adset_name, ad_id, ad_name, form_id, page_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, referrer, page_url,
      programme_interest, was_duplicate, enquiry_kind, received_at)
    values (new_lead_id, ch, acq, nullif(p ->> 'platform', ''), nullif(p ->> 'enquiry_type', ''), ext, cid, nullif(p ->> 'campaign_name', ''),
      nullif(p ->> 'adset_id', ''), nullif(p ->> 'adset_name', ''), nullif(p ->> 'ad_id', ''), nullif(p ->> 'ad_name', ''), nullif(p ->> 'form_id', ''), nullif(p ->> 'page_id', ''),
      nullif(p ->> 'utm_source', ''), nullif(p ->> 'utm_medium', ''), nullif(p ->> 'utm_campaign', ''), nullif(p ->> 'utm_content', ''), nullif(p ->> 'utm_term', ''),
      nullif(p ->> 'referrer', ''), nullif(p ->> 'page_url', ''), prog, false, 'NEW', recv)
    returning id into enq_id;
    insert into public.consent_records (lead_id, channel, given, consent_text, consent_version)
      values (new_lead_id, ch, consent, nullif(p ->> 'consent_text', ''), nullif(p ->> 'consent_version', ''));
    perform public._log_activity(new_lead_id, p_actor, 'LEAD_RECEIVED',
      'Lead received from ' || case when acq = 'META' and ch = 'WEBSITE' then 'the website (Meta ad click)'
                                    when acq = 'META' then coalesce(initcap(nullif(p ->> 'platform', '')), 'Meta') || coalesce(' campaign ' || nullif(p ->> 'campaign_name', ''), '')
                                    else src_label end,
      jsonb_build_object('channel', ch, 'acquisition_source', acq, 'enquiry_id', enq_id));
    perform public._notify_admins('NEW_LEAD', 'New lead received', coalesce(nm, 'Unknown student') || ' via ' || label, new_lead_id, '/admin/leads/' || new_lead_id, 'lead:' || new_lead_id::text);
    if review_with is not null then
      perform public._record_duplicate_candidate(new_lead_id, review_with, review_reason, review_category, review_fields, review_score);
      perform public._refresh_needs_review(array[new_lead_id, review_with]);
      perform public._notify_admins('DUPLICATE_REVIEW', 'Possible duplicate needs review', coalesce(nm, 'Unknown student') || ' shares contact details with another student', new_lead_id, '/admin/leads/duplicates', 'dup:' || new_lead_id::text);
    end if;
    if p_allow_auto then assigned := public._auto_assign(new_lead_id); end if;
  end if;

  return jsonb_build_object('lead_id', new_lead_id, 'lead_code', code, 'is_new', not dup, 'matched', dup, 'match_reason', reason,
    'enquiry_id', enq_id, 'enquiry_kind', kind, 'duplicate_event', false, 'flagged_for_review', review_with is not null,
    'duplicate_category', review_category, 'auto_assigned_to', assigned);
exception when unique_violation then
  if ext is not null then
    select e.lead_id into new_lead_id from public.lead_enquiries e where e.channel = ch and e.external_id = ext;
    if found then return jsonb_build_object('lead_id', new_lead_id, 'is_new', false, 'duplicate_event', true); end if;
  end if;
  raise;
end $$;

-- ───────────────────────── review: summary, list, detail ─────────────────────────
create or replace function public._dup_lead_card(p_lead uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', l.id, 'lead_code', l.lead_code, 'full_name', l.full_name, 'mobile', l.mobile, 'alternate_mobile', l.alternate_mobile, 'email', l.email,
    'programme', l.programme, 'state', l.state, 'district', l.district, 'stage', l.stage, 'created_at', l.created_at, 'deleted_at', l.deleted_at, 'merged_into', l.merged_into,
    'acquisition_source', l.acquisition_source, 'source_detail', l.source_detail, 'campaign_name', l.campaign_name, 'is_synthetic', l.is_synthetic,
    'assigned_to', l.assigned_to, 'assigned_name', (select full_name from public.user_profiles u where u.id = l.assigned_to),
    'consent_given', l.consent_given, 'consent_at', l.consent_at,
    'consent_records', (select count(*) from public.consent_records c where c.lead_id = l.id),
    'consent_version', (select c.consent_version from public.consent_records c where c.lead_id = l.id and c.given order by c.recorded_at desc limit 1),
    'first_enquiry_at', (select min(e.received_at) from public.lead_enquiries e where e.lead_id = l.id),
    'latest_enquiry_at', (select max(e.received_at) from public.lead_enquiries e where e.lead_id = l.id),
    'enquiries', (select count(*) from public.lead_enquiries e where e.lead_id = l.id and e.enquiry_kind <> 'RAPID_REPEAT'),
    'notes', (select count(*) from public.lead_notes n where n.lead_id = l.id),
    'activities', (select count(*) from public.lead_activities a where a.lead_id = l.id),
    'calls', (select count(*) from public.call_logs c where c.lead_id = l.id),
    'messages', (select count(*) from public.whatsapp_messages w where w.lead_id = l.id),
    'applications', (select count(*) from public.applications a where a.lead_id = l.id),
    'application_status', (select a.app_status from public.applications a where a.lead_id = l.id),
    'admissions', (select count(*) from public.admissions a where a.lead_id = l.id),
    'admission_status', l.admission_status
  ) from public.leads l where l.id = p_lead
$$;

create or replace function public.crm_duplicate_summary(p_scope text default 'PRODUCTION') returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return (select jsonb_build_object(
    'pending', count(*) filter (where d.status = 'OPEN' and (d.snoozed_until is null or d.snoozed_until <= now())),
    'snoozed', count(*) filter (where d.status = 'OPEN' and d.snoozed_until > now()),
    'high_confidence', count(*) filter (where d.status = 'OPEN' and d.category = 'HIGH_CONFIDENCE'),
    'resolved', count(*) filter (where d.status in ('MERGED', 'LINKED')),
    'separate', count(*) filter (where d.status in ('KEPT_SEPARATE', 'DISMISSED')),
    'repeat_enquiries', (select count(*) from public.lead_enquiries e join public.leads l on l.id = e.lead_id
                          where e.enquiry_kind = 'REPEAT' and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope))
  ) from public.duplicate_candidates d join public.leads l on l.id = d.lead_id where public._scope_ok(l.is_synthetic, p_scope));
end $$;

create or replace function public.crm_duplicate_list(p_tab text, p_scope text default 'PRODUCTION', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare lim integer := greatest(1, least(coalesce(p_limit, 50), 200)); off integer := greatest(0, coalesce(p_offset, 0)); tab text := lower(coalesce(p_tab, 'pending')); total integer; items jsonb;
begin
  perform public._require_admin();
  if tab not in ('pending', 'high', 'resolved', 'separate') then raise exception 'Unknown tab' using errcode = 'P0001'; end if;
  with f as (
    select d.* from public.duplicate_candidates d join public.leads l on l.id = d.lead_id
     where public._scope_ok(l.is_synthetic, p_scope)
       and case tab when 'pending' then d.status = 'OPEN'
                    when 'high' then d.status = 'OPEN' and d.category = 'HIGH_CONFIDENCE'
                    when 'resolved' then d.status in ('MERGED', 'LINKED')
                    else d.status in ('KEPT_SEPARATE', 'DISMISSED') end)
  select (select count(*) from f),
         coalesce((select jsonb_agg(x order by (x ->> 'sort') desc) from (
           select jsonb_build_object('id', d.id, 'status', d.status, 'category', d.category, 'reason', d.reason, 'score', d.score, 'match_fields', d.match_fields,
                  'created_at', d.created_at, 'reviewed_at', d.reviewed_at, 'reviewed_by', (select full_name from public.user_profiles u where u.id = d.reviewed_by),
                  'decision_note', d.decision_note, 'snoozed_until', d.snoozed_until, 'reopened_at', d.reopened_at, 'shared_guardian', d.shared_guardian,
                  'a', public._dup_lead_card(d.lead_id), 'b', public._dup_lead_card(d.matched_lead_id),
                  'sort', coalesce(d.reviewed_at, d.created_at)::text) x
             from f d order by coalesce(d.reviewed_at, d.created_at) desc limit lim offset off) q), '[]'::jsonb)
    into total, items;
  return jsonb_build_object('total', total, 'items', items);
end $$;

create or replace function public.crm_repeat_enquiries(p_scope text default 'PRODUCTION', p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare lim integer := greatest(1, least(coalesce(p_limit, 50), 200)); off integer := greatest(0, coalesce(p_offset, 0));
begin
  perform public._require_admin();
  return jsonb_build_object(
    'total', (select count(*) from public.lead_enquiries e join public.leads l on l.id = e.lead_id where e.enquiry_kind in ('REPEAT', 'RAPID_REPEAT') and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope)),
    'items', coalesce((select jsonb_agg(x order by (x ->> 'received_at') desc) from (
      select jsonb_build_object('enquiry_id', e.id, 'lead_id', l.id, 'lead_code', l.lead_code, 'full_name', l.full_name, 'mobile', l.mobile, 'programme', e.programme_interest,
             'first_programme', l.programme, 'channel', e.channel, 'acquisition_source', e.acquisition_source, 'campaign_name', e.campaign_name, 'enquiry_type', e.enquiry_type,
             'kind', e.enquiry_kind, 'match_reason', e.match_reason, 'received_at', e.received_at, 'assigned_name', (select full_name from public.user_profiles u where u.id = l.assigned_to),
             'total_enquiries', l.total_enquiries) x
        from public.lead_enquiries e join public.leads l on l.id = e.lead_id
       where e.enquiry_kind in ('REPEAT', 'RAPID_REPEAT') and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope)
       order by e.received_at desc limit lim offset off) q), '[]'::jsonb));
end $$;

-- Protected-record rank: 3 confirmed admission · 2 substantive application (submitted / reference / fee, document or eligibility activity) · 1 any application or admission row · 0 none.
create or replace function public._lead_protection(p_lead uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case
    when l.admission_status = 'CONFIRMED' or exists (select 1 from public.admissions a where a.lead_id = l.id and a.status = 'VERIFIED') then 3
    when exists (select 1 from public.applications a where a.lead_id = l.id and (a.submitted_at is not null or a.reference_number is not null or a.fee_status <> 'NOT_STARTED' or a.document_status <> 'NOT_STARTED' or a.eligibility_status <> 'NOT_STARTED'))
      or exists (select 1 from public.admissions a where a.lead_id = l.id and a.status <> 'REVOKED') then 2
    when exists (select 1 from public.applications a where a.lead_id = l.id) or exists (select 1 from public.admissions a where a.lead_id = l.id) then 1
    else 0 end
  from public.leads l where l.id = p_lead
$$;

create or replace function public.crm_duplicate_detail(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare d public.duplicate_candidates%rowtype; ra integer; rb integer; older uuid; survivor uuid; blocked text; resolution text;
begin
  perform public._require_admin();
  select * into d from public.duplicate_candidates where id = p_id;
  if not found then raise exception 'Duplicate review item not found' using errcode = 'P0001'; end if;
  ra := public._lead_protection(d.lead_id); rb := public._lead_protection(d.matched_lead_id);
  older := (select id from public.leads where id in (d.lead_id, d.matched_lead_id) order by created_at, id limit 1);
  survivor := case when ra > rb then d.lead_id when rb > ra then d.matched_lead_id else older end;
  if ra = 3 and rb = 3 then blocked := 'Both students have confirmed admissions. They cannot be merged — keep them as separate students.';
  elsif ra >= 2 and rb >= 2 then blocked := 'Both students have application or admission records in progress. These are protected and cannot be merged — keep them as separate students.';
  elsif ra >= 1 and rb >= 1 then resolution := 'ARCHIVE_OTHER_APPLICATION'; end if;
  return jsonb_build_object(
    'candidate', jsonb_build_object('id', d.id, 'status', d.status, 'category', d.category, 'reason', d.reason, 'score', d.score, 'match_fields', d.match_fields, 'created_at', d.created_at,
                  'reviewed_at', d.reviewed_at, 'decision_note', d.decision_note, 'snoozed_until', d.snoozed_until, 'reopened_at', d.reopened_at, 'reopen_reason', d.reopen_reason, 'shared_guardian', d.shared_guardian),
    'a', public._dup_lead_card(d.lead_id), 'b', public._dup_lead_card(d.matched_lead_id),
    'suggested_survivor', survivor, 'protection', jsonb_build_object('a', ra, 'b', rb),
    'merge_blocked_reason', blocked, 'merge_requires_resolution', resolution,
    'history', coalesce((select jsonb_agg(jsonb_build_object('action', e.action, 'note', e.note, 'at', e.created_at, 'by', (select full_name from public.user_profiles u where u.id = e.actor)) order by e.created_at desc)
                           from public.duplicate_review_events e where e.candidate_id = d.id), '[]'::jsonb));
end $$;

-- ───────────────────────── merge (protected) ─────────────────────────
-- Moves the history of p_drop into p_keep and archives p_drop (soft-deleted, merged_into = p_keep). Nothing is deleted.
-- Applications cannot change lead (guard trigger since 0019): the surviving record MUST be the one holding the more advanced application/admission.
create or replace function public._merge_leads(p_keep uuid, p_drop uuid, p_actor uuid, p_mode text, p_resolution text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k public.leads%rowtype; x public.leads%rowtype; pk integer; pd integer; older public.leads%rowtype; moved jsonb;
begin
  if p_keep = p_drop then raise exception 'A record cannot be merged into itself' using errcode = 'P0001'; end if;
  perform 1 from public.leads where id in (p_keep, p_drop) order by id for update;
  select * into k from public.leads where id = p_keep; select * into x from public.leads where id = p_drop;
  if k.id is null or x.id is null or k.deleted_at is not null or x.deleted_at is not null then raise exception 'One of the records is no longer active' using errcode = 'P0001'; end if;
  if k.is_synthetic <> x.is_synthetic then raise exception 'Test and production records can never be merged' using errcode = 'P0001'; end if;
  pk := public._lead_protection(p_keep); pd := public._lead_protection(p_drop);
  if pk = 3 and pd = 3 then raise exception 'PROTECTED_CONFLICT: both students have confirmed admissions and cannot be merged' using errcode = 'P0001'; end if;
  if pk >= 2 and pd >= 2 then raise exception 'PROTECTED_CONFLICT: both students have application or admission records in progress and cannot be merged' using errcode = 'P0001'; end if;
  if pd > pk then raise exception 'PROTECTED_SURVIVOR: the record that holds the application or admission must be the one kept' using errcode = 'P0001'; end if;
  if pk >= 1 and pd >= 1 and coalesce(p_resolution, '') <> 'ARCHIVE_OTHER_APPLICATION' then
    raise exception 'PROTECTED_CONFLICT: both students have an application record. Confirm the resolution "archive the other record''s draft application" to continue' using errcode = 'P0001';
  end if;
  if p_mode = 'LINK_REPEAT' and pd >= 1 then raise exception 'PROTECTED_CONFLICT: a record with an application or admission cannot be linked as a repeat enquiry' using errcode = 'P0001'; end if;

  perform set_config('app.maintenance', 'on', true);
  update public.lead_enquiries set lead_id = p_keep, was_duplicate = true, enquiry_kind = case when enquiry_kind = 'NEW' then 'REPEAT' else enquiry_kind end,
         match_reason = coalesce(match_reason, 'ADMIN_REVIEW') where lead_id = p_drop;
  update public.lead_notes set lead_id = p_keep where lead_id = p_drop;
  update public.lead_activities set lead_id = p_keep where lead_id = p_drop;
  update public.lead_status_history set lead_id = p_keep where lead_id = p_drop;
  update public.call_logs set lead_id = p_keep where lead_id = p_drop;
  update public.follow_ups set lead_id = p_keep where lead_id = p_drop;
  update public.lead_assignments set lead_id = p_keep where lead_id = p_drop;
  update public.whatsapp_conversations set lead_id = p_keep where lead_id = p_drop;
  update public.whatsapp_messages set lead_id = p_keep where lead_id = p_drop;
  update public.consent_records set lead_id = p_keep where lead_id = p_drop;
  update public.notifications set lead_id = p_keep where lead_id = p_drop;
  -- Admissions move only when the survivor has none (unique per lead); applications stay with their record (cannot move) — see header.
  update public.admissions set lead_id = p_keep where lead_id = p_drop and not exists (select 1 from public.admissions where lead_id = p_keep);

  select * into older from public.leads where id in (p_keep, p_drop) order by created_at, id limit 1;
  update public.leads set
    total_enquiries = (select count(*) from public.lead_enquiries e where e.lead_id = p_keep and e.enquiry_kind <> 'RAPID_REPEAT'),
    email = coalesce(email, x.email),
    alternate_mobile = coalesce(alternate_mobile, x.alternate_mobile, case when x.mobile is distinct from mobile then x.mobile end),
    state = coalesce(state, x.state), district = coalesce(district, x.district), qualification = coalesce(qualification, x.qualification), stream = coalesce(stream, x.stream),
    programme = coalesce(programme, x.programme),
    assigned_to = coalesce(assigned_to, x.assigned_to), assigned_at = coalesce(assigned_at, x.assigned_at), assigned_by = coalesce(assigned_by, x.assigned_by),
    consent_given = consent_given or x.consent_given, consent_at = least(consent_at, x.consent_at),
    acquisition_source = older.acquisition_source, acquisition_platform = older.acquisition_platform,
    campaign_id = coalesce(older.campaign_id, campaign_id), campaign_name = coalesce(older.campaign_name, campaign_name), ad_name = coalesce(older.ad_name, ad_name),
    source_detail = coalesce(older.source_detail, source_detail),
    needs_review = false, version = version + 1
  where id = p_keep;
  perform public._refresh_next_follow_up(p_keep);
  update public.leads set deleted_at = now(), merged_into = p_keep, merged_at = now(), needs_review = false, next_follow_up_at = null,
         notes = 'Merged into ' || (select lead_code from public.leads where id = p_keep) where id = p_drop;
  -- Other open review items of the archived record follow the survivor (or disappear when they would become self-pairs / duplicates).
  update public.duplicate_candidates c set lead_id = p_keep, updated_at = now() where c.status = 'OPEN' and c.lead_id = p_drop and c.matched_lead_id <> p_keep
     and not exists (select 1 from public.duplicate_candidates o where least(o.lead_id, o.matched_lead_id) = least(p_keep, c.matched_lead_id) and greatest(o.lead_id, o.matched_lead_id) = greatest(p_keep, c.matched_lead_id));
  update public.duplicate_candidates c set matched_lead_id = p_keep, updated_at = now() where c.status = 'OPEN' and c.matched_lead_id = p_drop and c.lead_id <> p_keep
     and not exists (select 1 from public.duplicate_candidates o where least(o.lead_id, o.matched_lead_id) = least(p_keep, c.lead_id) and greatest(o.lead_id, o.matched_lead_id) = greatest(p_keep, c.lead_id));
  delete from public.duplicate_candidates where status = 'OPEN' and (lead_id = p_drop or matched_lead_id = p_drop);
  perform public._refresh_needs_review(array[p_keep]);
  moved := jsonb_build_object('survivor', p_keep, 'archived', p_drop, 'archived_application', pd >= 1 and pk >= 1, 'survivor_protection', pk, 'archived_protection', pd);
  perform public._log_activity(p_keep, p_actor, case when p_mode = 'LINK_REPEAT' then 'ENQUIRY_LINKED' else 'LEAD_MERGED' end,
    case when p_mode = 'LINK_REPEAT' then 'Enquiry linked to this student as a repeat enquiry after review' else 'Duplicate record merged into this lead after review' end, moved);
  perform public._audit(p_actor, case when p_mode = 'LINK_REPEAT' then 'DUPLICATE_LINKED' else 'DUPLICATE_MERGED' end, 'lead', p_keep::text, moved);
  return moved;
end $$;

-- ───────────────────────── review decisions ─────────────────────────
-- p: { survivor?: uuid, resolution?: 'ARCHIVE_OTHER_APPLICATION', note?: text, shared_guardian?: bool, snooze_days?: int }
create or replace function public.crm_duplicate_decide(p_id uuid, p_action text, p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public._require_admin();
  d public.duplicate_candidates%rowtype;
  act text := upper(coalesce(p_action, ''));
  note text := left(nullif(trim(coalesce(p ->> 'note', '')), ''), 500);
  want uuid := nullif(p ->> 'survivor', '')::uuid;
  ra integer; rb integer; older uuid; keep uuid; drop_id uuid; res jsonb; days integer; fp text;
begin
  select * into d from public.duplicate_candidates where id = p_id for update;
  if not found then raise exception 'Duplicate review item not found' using errcode = 'P0001'; end if;
  if d.status <> 'OPEN' then raise exception 'This review item has already been resolved' using errcode = 'P0001'; end if;
  if act not in ('MERGE', 'LINK_REPEAT', 'KEEP_SEPARATE', 'REVIEW_LATER') then raise exception 'Unknown action' using errcode = 'P0001'; end if;

  if act = 'REVIEW_LATER' then
    days := greatest(1, least(coalesce(nullif(p ->> 'snooze_days', '')::int, 7), 60));
    update public.duplicate_candidates set snoozed_until = now() + make_interval(days => days), decision_note = coalesce(note, decision_note), updated_at = now() where id = p_id;
    insert into public.duplicate_review_events (candidate_id, lead_id, matched_lead_id, action, actor, note, snapshot) values (p_id, d.lead_id, d.matched_lead_id, 'REVIEW_LATER', actor, note, jsonb_build_object('days', days));
    return jsonb_build_object('status', 'OPEN', 'snoozed_days', days);
  end if;

  if act = 'KEEP_SEPARATE' then
    fp := public._dup_fingerprint(d.lead_id, d.matched_lead_id, d.match_fields);
    update public.duplicate_candidates set status = 'KEPT_SEPARATE', reviewed_by = actor, reviewed_at = now(), decision_note = note, shared_guardian = coalesce((p ->> 'shared_guardian')::boolean, false),
           decided_fingerprint = fp, snoozed_until = null, updated_at = now() where id = p_id;
    perform public._refresh_needs_review(array[d.lead_id, d.matched_lead_id]);
    insert into public.duplicate_review_events (candidate_id, lead_id, matched_lead_id, action, actor, note, snapshot)
      values (p_id, d.lead_id, d.matched_lead_id, 'KEPT_SEPARATE', actor, note, jsonb_build_object('shared_guardian', coalesce((p ->> 'shared_guardian')::boolean, false), 'fields', d.match_fields));
    perform public._audit(actor, 'DUPLICATE_KEPT_SEPARATE', 'lead', d.lead_id::text, jsonb_build_object('matched', d.matched_lead_id));
    return jsonb_build_object('status', 'KEPT_SEPARATE');
  end if;

  -- MERGE / LINK_REPEAT: the record holding the more advanced application/admission survives; otherwise the older one (original source and history).
  ra := public._lead_protection(d.lead_id); rb := public._lead_protection(d.matched_lead_id);
  older := (select id from public.leads where id in (d.lead_id, d.matched_lead_id) order by created_at, id limit 1);
  keep := case when ra > rb then d.lead_id when rb > ra then d.matched_lead_id else older end;
  if want is not null then
    if want not in (d.lead_id, d.matched_lead_id) then raise exception 'The chosen record is not part of this review item' using errcode = 'P0001'; end if;
    keep := want;
  end if;
  drop_id := case when keep = d.lead_id then d.matched_lead_id else d.lead_id end;
  -- Resolve the item first so the merge's clean-up of other open items never removes it; any protected-record refusal raises and rolls everything back.
  update public.duplicate_candidates set status = case when act = 'LINK_REPEAT' then 'LINKED' else 'MERGED' end, reviewed_by = actor, reviewed_at = now(), decision_note = note, updated_at = now() where id = p_id;
  res := public._merge_leads(keep, drop_id, actor, act, p ->> 'resolution');
  insert into public.duplicate_review_events (candidate_id, lead_id, matched_lead_id, action, actor, note, snapshot)
    values (p_id, d.lead_id, d.matched_lead_id, case when act = 'LINK_REPEAT' then 'LINKED' else 'MERGED' end, actor, note, res);
  return jsonb_build_object('status', case when act = 'LINK_REPEAT' then 'LINKED' else 'MERGED' end, 'survivor', keep, 'archived', drop_id);
end $$;

-- Legacy entry point (kept for existing callers / tests): DISMISS = keep separate.
create or replace function public.crm_resolve_duplicate(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if upper(coalesce(p_action, '')) = 'DISMISS' then perform public.crm_duplicate_decide(p_id, 'KEEP_SEPARATE', '{}');
  elsif upper(coalesce(p_action, '')) = 'MERGE' then perform public.crm_duplicate_decide(p_id, 'MERGE', '{}');
  else perform public._require_admin(); raise exception 'Unknown action' using errcode = 'P0001'; end if;
end $$;

-- ───────────────────────── backfill existing review items ─────────────────────────
update public.duplicate_candidates set
  category = case when reason like 'SHARED_%' then 'SHARED_CONTACT' else 'AMBIGUOUS' end,
  match_fields = array_remove(array[case when reason like '%MOBILE%' then 'MOBILE' end, case when reason like '%EMAIL%' then 'EMAIL' end], null)
where match_fields = '{}';
update public.duplicate_candidates set fingerprint = public._dup_fingerprint(lead_id, matched_lead_id, match_fields) where fingerprint is null;
update public.duplicate_candidates set decided_fingerprint = fingerprint where status in ('DISMISSED', 'KEPT_SEPARATE') and decided_fingerprint is null;

-- ───────────────────────── counters: one definition of "needs review", unique students vs enquiries ─────────────────────────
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
    -- pending review items (RLS: administrators only; snoozed items are excluded until their date)
    'duplicates', (select count(*) from public.duplicate_candidates d join public.leads l on l.id = d.lead_id
                    where d.status = 'OPEN' and (d.snoozed_until is null or d.snoozed_until <= now()) and l.deleted_at is null and public._scope_ok(l.is_synthetic, p_scope))
  )
$$;

-- Dashboard: unique students and enquiries are tracked separately. Accidental double submits (RAPID_REPEAT) are stored but not counted;
-- 'duplicate_enquiries' now means genuine repeat enquiries; pending_duplicates is the open review queue (administrators only via RLS).
create or replace function public.crm_dashboard_stats(p_from timestamptz, p_to timestamptz, p_scope text) returns jsonb
language sql stable security invoker set search_path = public as $$
  with day0 as (select public._ist_day_start() as s),
  all_l as (select * from public.leads where deleted_at is null and public._scope_ok(is_synthetic, p_scope)),
  c as (select * from all_l where created_at >= p_from and created_at < p_to),
  fu as (select f.scheduled_at from public.follow_ups f where f.status = 'PENDING' and public._lead_in_scope(f.lead_id, p_scope))
  select jsonb_build_object(
    'scope', upper(coalesce(p_scope, 'PRODUCTION')),
    'total_unique', (select count(*) from c),
    'total_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and e.enquiry_kind <> 'RAPID_REPEAT' and public._lead_in_scope(e.lead_id, p_scope)),
    'duplicate_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and e.enquiry_kind = 'REPEAT' and public._lead_in_scope(e.lead_id, p_scope)),
    'repeat_enquiries', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and e.enquiry_kind = 'REPEAT' and public._lead_in_scope(e.lead_id, p_scope)),
    'rapid_repeats', (select count(*) from public.lead_enquiries e where e.received_at >= p_from and e.received_at < p_to and e.enquiry_kind = 'RAPID_REPEAT' and public._lead_in_scope(e.lead_id, p_scope)),
    'pending_duplicates', (select count(*) from public.duplicate_candidates d join all_l l on l.id = d.lead_id where d.status = 'OPEN' and (d.snoozed_until is null or d.snoozed_until <= now())),
    'new_today', (select count(*) from all_l l, day0 where l.created_at >= day0.s),
    'assigned_today', (select count(*) from all_l l, day0 where l.assigned_at >= day0.s),
    'assignment_events', (select count(distinct a.lead_id) from public.lead_assignments a join all_l l on l.id = a.lead_id where a.assigned_to is not null and a.assigned_at >= p_from and a.assigned_at < p_to),
    'current_assigned', (select count(*) from c where assigned_to is not null),
    'current_unassigned_open', (select count(*) from c where assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_unassigned_closed', (select count(*) from c where assigned_to is null and stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_open', (select count(*) from c where stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_closed', (select count(*) from c where stage in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'current_new_stage', (select count(*) from c where stage = 'NEW_LEAD'),
    'unassigned', (select count(*) from all_l where assigned_to is null and stage not in ('INVALID_LEAD','CLOSED','NOT_INTERESTED','NOT_ELIGIBLE')),
    'assigned', (select count(*) from c where assigned_to is not null),
    'all_assigned', (select count(*) from all_l where assigned_to is not null),
    'uncontacted', (select count(*) from all_l where assigned_to is not null and stage = 'NEW_LEAD'),
    'contacted', (select count(*) from c where first_contacted_at is not null),
    'interested', (select count(*) from c where first_interested_at is not null),
    'qualified', (select count(*) from c where first_qualified_at is not null),
    'followups_today', (select count(*) from fu, day0 where scheduled_at >= greatest(day0.s, now()) and scheduled_at < day0.s + interval '1 day'),
    'overdue', (select count(*) from fu where scheduled_at < now()),
    'applications', (select count(*) from c where application_submitted_at is not null),
    'confirmed', (select count(*) from c where admission_confirmed_at is not null),
    'closed', (select count(*) from c where stage in ('NOT_INTERESTED','NOT_ELIGIBLE','INVALID_LEAD','CLOSED')),
    'current_interested', (select count(*) from all_l where stage = 'INTERESTED'),
    'current_qualified', (select count(*) from all_l where stage = 'QUALIFIED'),
    'all_applications', (select count(*) from all_l where application_submitted_at is not null),
    'all_confirmed', (select count(*) from all_l where admission_confirmed_at is not null),
    'needs_review', (select count(*) from all_l where needs_review)
  )
$$;

-- ───────────────────────── privileges (least privilege; nothing for anon / PUBLIC) ─────────────────────────
revoke all on function public.crm_record_delivery(jsonb), public.crm_claim_mirror_retries(integer) from public, anon, authenticated;
grant execute on function public.crm_record_delivery(jsonb), public.crm_claim_mirror_retries(integer) to service_role;

revoke all on function public.crm_delivery_overview(integer), public.crm_duplicate_summary(text), public.crm_duplicate_list(text, text, integer, integer),
  public.crm_repeat_enquiries(text, integer, integer), public.crm_duplicate_detail(uuid), public.crm_duplicate_decide(uuid, text, jsonb), public.crm_resolve_duplicate(uuid, text) from public, anon;
grant execute on function public.crm_delivery_overview(integer), public.crm_duplicate_summary(text), public.crm_duplicate_list(text, text, integer, integer),
  public.crm_repeat_enquiries(text, integer, integer), public.crm_duplicate_detail(uuid), public.crm_duplicate_decide(uuid, text, jsonb), public.crm_resolve_duplicate(uuid, text) to authenticated;

-- internal helpers: callable only by the definer functions above (no direct execution by any API role)
revoke all on function public._name_tokens(text), public._token_match(text, text), public._dup_contact(uuid), public._dup_fingerprint(uuid, uuid, text[]),
  public._refresh_needs_review(uuid[]), public._record_duplicate_candidate(uuid, uuid, text, text, text[], numeric), public._dup_lead_card(uuid), public._lead_protection(uuid),
  public._merge_leads(uuid, uuid, uuid, text, text), public._names_alike(text, text) from public, anon, authenticated, service_role;

-- Realtime: the sidebar badge and review tabs refresh when review items / delivery rows change (RLS still limits events to administrators).
do $$ declare t text; begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['duplicate_candidates', 'lead_delivery_status'] loop
      begin execute format('alter publication supabase_realtime add table public.%I', t);
      exception when duplicate_object then null; when others then null; end;
    end loop;
  end if;
end $$;
