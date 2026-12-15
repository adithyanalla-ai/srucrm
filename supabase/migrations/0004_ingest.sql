-- Lead ingestion: one shared, idempotent, de-duplicating core used by Website, Meta, WhatsApp, Manual and Import adapters.
-- Adapters (Next.js API routes) validate/normalise the source payload; this function owns matching and persistence
-- so that concurrent webhooks can never create two records for the same student.

create or replace function public._norm_mobile(raw text) returns text
language plpgsql immutable as $$
declare d text;
begin
  if raw is null then return null; end if;
  d := regexp_replace(raw, '\D', '', 'g');
  if length(d) = 12 and d like '91%' then d := substr(d, 3);
  elsif length(d) = 11 and d like '0%' then d := substr(d, 2);
  end if;
  if length(d) = 10 and d ~ '^[6-9]' then return '+91' || d; end if;
  return null;
end $$;

create or replace function public._names_alike(a text, b text) returns boolean
language plpgsql stable set search_path = public, extensions as $$
declare ta text; tb text; fa text; fb text;
begin
  a := lower(trim(coalesce(a, ''))); b := lower(trim(coalesce(b, '')));
  if a = '' or b = '' then return true; end if;                      -- nothing to contradict
  if a = b or a like b || '%' or b like a || '%' then return true; end if;
  if similarity(a, b) >= 0.4 then return true; end if;
  fa := split_part(a, ' ', 1); fb := split_part(b, ' ', 1);
  -- same first name and one side is a single token ("Rahul" vs "Rahul Sharma")
  return fa = fb and (position(' ' in a) = 0 or position(' ' in b) = 0);
end $$;

create or replace function public._upsert_campaign(p jsonb, p_source public.lead_source) returns uuid
language plpgsql security definer set search_path = public as $$
declare cid uuid; nm text := nullif(trim(coalesce(p ->> 'campaign_name', '')), '');
begin
  if nm is null then return null; end if;
  insert into public.campaigns (source, platform, external_campaign_id, name, external_adset_id, adset_name, external_ad_id, ad_name)
  values (p_source, p ->> 'platform', nullif(p ->> 'campaign_id', ''), nm, nullif(p ->> 'adset_id', ''), nullif(p ->> 'adset_name', ''),
          nullif(p ->> 'ad_id', ''), nullif(p ->> 'ad_name', ''))
  on conflict (source, coalesce(external_campaign_id, ''), coalesce(external_ad_id, ''), name)
  do update set updated_at = now() returning id into cid;
  return cid;
end $$;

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
  cid uuid;
  m public.leads%rowtype;
  cand record;
  new_lead_id uuid;
  enq_id uuid;
  dup boolean := false;
  reason text;
  review_with uuid;
  review_reason text;
  existing_enq uuid;
  label text;
  src_label text;
  assigned uuid;
  code text;
begin
  if mob is null and em is null and nm is null then
    raise exception 'A lead needs at least a name, a valid mobile number or an email' using errcode = 'P0001';
  end if;

  -- Serialise concurrent ingests for the same person / external event.
  perform pg_advisory_xact_lock(hashtextextended('lead:' || coalesce(mob, em, ext, gen_random_uuid()::text), 0));

  -- 1) Event idempotency (webhook retries, double forwarding): the same channel + external id is never processed twice.
  if ext is not null then
    select e.lead_id into new_lead_id from public.lead_enquiries e where e.channel = ch and e.external_id = ext;
    if found then
      return jsonb_build_object('lead_id', new_lead_id, 'is_new', false, 'duplicate_event', true);
    end if;
  end if;

  cid := public._upsert_campaign(p, acq);
  src_label := case ch when 'META' then 'Meta Lead Ads' when 'WEBSITE' then 'the website' when 'WHATSAPP' then 'WhatsApp' when 'MANUAL' then 'a manual entry' else 'an import' end;

  -- 2) Match an existing student.
  if mob is not null then
    for cand in select * from public.leads l where l.mobile = mob and l.admission_year = yr and l.deleted_at is null order by l.created_at loop
      if ch = 'WHATSAPP' or public._names_alike(nm, cand.full_name) then
        m := cand; reason := 'MOBILE'; exit;
      elsif review_with is null then
        review_with := cand.id; review_reason := 'SHARED_MOBILE_DIFFERENT_NAME';   -- never auto-merge (parent's phone, siblings)
      end if;
    end loop;
  end if;
  if m.id is null and em is not null then
    for cand in select * from public.leads l where lower(l.email) = em and l.admission_year = yr and l.deleted_at is null order by l.created_at loop
      if public._names_alike(nm, cand.full_name) then
        m := cand; reason := 'EMAIL'; exit;
      elsif review_with is null then
        review_with := cand.id; review_reason := 'SHARED_EMAIL_DIFFERENT_NAME';
      end if;
    end loop;
  end if;

  if m.id is not null then
    -- ── existing student: add a touchpoint, fill blanks, never overwrite the original acquisition source ──
    dup := true;
    update public.leads set
      latest_channel = ch, total_enquiries = total_enquiries + 1,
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
      programme_interest, was_duplicate, match_reason, received_at)
    values (m.id, ch, acq, nullif(p ->> 'platform', ''), nullif(p ->> 'enquiry_type', ''), ext, cid, nullif(p ->> 'campaign_name', ''),
      nullif(p ->> 'adset_id', ''), nullif(p ->> 'adset_name', ''), nullif(p ->> 'ad_id', ''), nullif(p ->> 'ad_name', ''), nullif(p ->> 'form_id', ''), nullif(p ->> 'page_id', ''),
      nullif(p ->> 'utm_source', ''), nullif(p ->> 'utm_medium', ''), nullif(p ->> 'utm_campaign', ''), nullif(p ->> 'utm_content', ''), nullif(p ->> 'utm_term', ''),
      nullif(p ->> 'referrer', ''), nullif(p ->> 'page_url', ''), prog, true, reason, recv)
    returning id into enq_id;
    perform public._log_activity(m.id, p_actor, 'ENQUIRY_RECEIVED',
      'Another enquiry received via ' || src_label || coalesce(' (' || nullif(p ->> 'enquiry_type', '') || ')', '') || ' — matched to this student by ' || lower(reason),
      jsonb_build_object('channel', ch, 'enquiry_id', enq_id));
    if m.assigned_to is not null then
      perform public._notify(m.assigned_to, 'REENQUIRY', 'Existing lead enquired again', m.full_name || ' contacted via ' || src_label, m.id, '/counsellor/leads/' || m.id);
    else
      perform public._notify_admins('REENQUIRY', 'Unassigned lead enquired again', m.full_name || ' contacted via ' || src_label, m.id, '/admin/leads/' || m.id);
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
      coalesce((p ->> 'is_synthetic')::boolean, false), recv)
    returning id, lead_code into new_lead_id, code;
    label := case acq when 'META' then 'Meta' else initcap(lower(acq::text)) end;
    insert into public.lead_enquiries (lead_id, channel, acquisition_source, platform, enquiry_type, external_id, campaign_id, campaign_name,
      adset_id, adset_name, ad_id, ad_name, form_id, page_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, referrer, page_url,
      programme_interest, was_duplicate, received_at)
    values (new_lead_id, ch, acq, nullif(p ->> 'platform', ''), nullif(p ->> 'enquiry_type', ''), ext, cid, nullif(p ->> 'campaign_name', ''),
      nullif(p ->> 'adset_id', ''), nullif(p ->> 'adset_name', ''), nullif(p ->> 'ad_id', ''), nullif(p ->> 'ad_name', ''), nullif(p ->> 'form_id', ''), nullif(p ->> 'page_id', ''),
      nullif(p ->> 'utm_source', ''), nullif(p ->> 'utm_medium', ''), nullif(p ->> 'utm_campaign', ''), nullif(p ->> 'utm_content', ''), nullif(p ->> 'utm_term', ''),
      nullif(p ->> 'referrer', ''), nullif(p ->> 'page_url', ''), prog, false, recv)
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
      insert into public.duplicate_candidates (lead_id, matched_lead_id, reason, score)
        values (new_lead_id, review_with, review_reason, null) on conflict do nothing;
      update public.leads set needs_review = true where id = review_with;
      perform public._notify_admins('DUPLICATE_REVIEW', 'Possible duplicate needs review', coalesce(nm, 'Unknown student') || ' shares contact details with another student', new_lead_id, '/admin/leads/duplicates', 'dup:' || new_lead_id::text);
    end if;
    if p_allow_auto then assigned := public._auto_assign(new_lead_id); end if;
  end if;

  return jsonb_build_object('lead_id', new_lead_id, 'lead_code', code, 'is_new', not dup, 'matched', dup, 'match_reason', reason,
    'enquiry_id', enq_id, 'duplicate_event', false, 'flagged_for_review', review_with is not null, 'auto_assigned_to', assigned);
exception when unique_violation then
  -- A concurrent request with the same channel + external id won the race: report it as an idempotent replay.
  if ext is not null then
    select e.lead_id into new_lead_id from public.lead_enquiries e where e.channel = ch and e.external_id = ext;
    if found then return jsonb_build_object('lead_id', new_lead_id, 'is_new', false, 'duplicate_event', true); end if;
  end if;
  raise;
end $$;

-- Server-only entry point (service role). Never exposed to browsers.
create or replace function public.crm_ingest_lead(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin return public._ingest_core(p, null, true); end $$;

create or replace function public.crm_create_manual_lead(p jsonb, p_assign_to uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); r jsonb; lid uuid;
begin
  r := public._ingest_core(p || jsonb_build_object('channel', 'MANUAL', 'acquisition_source', coalesce(p ->> 'acquisition_source', 'MANUAL')), actor, p_assign_to is null);
  lid := (r ->> 'lead_id')::uuid;
  if p_assign_to is not null and coalesce((r ->> 'is_new')::boolean, false) then perform public._assign_one(lid, p_assign_to, actor, 'MANUAL', 'Assigned at creation'); end if;
  perform public._audit(actor, 'LEAD_CREATED_MANUAL', 'lead', lid::text, '{}');
  return r;
end $$;

create or replace function public.crm_import_rows(p_rows jsonb, p_meta jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := public._require_admin(); row jsonb; i int := 0; created int := 0; merged int := 0; failed int := 0; fails jsonb := '[]'::jsonb;
  r jsonb; job uuid; assign_to uuid := nullif(p_meta ->> 'assign_to', '')::uuid; lid uuid;
begin
  if not coalesce((p_meta ->> 'consent_confirmed')::boolean, false) then
    raise exception 'Confirm that the students in this file may be contacted before importing' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'Import at most 5000 rows at a time' using errcode = 'P0001'; end if;
  for row in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    begin
      r := public._ingest_core(row || jsonb_build_object('channel', 'IMPORT', 'acquisition_source', 'IMPORT',
             'campaign_name', coalesce(nullif(row ->> 'campaign_name', ''), p_meta ->> 'campaign_name', p_meta ->> 'source_label'), 'consent', true,
             'consent_text', 'Imported by administrator with confirmed permission'), actor, assign_to is null);
      lid := (r ->> 'lead_id')::uuid;
      if coalesce((r ->> 'is_new')::boolean, false) then
        created := created + 1;
        if assign_to is not null then perform public._assign_one(lid, assign_to, actor, 'IMPORT', 'Assigned during import'); end if;
      else merged := merged + 1; end if;
    exception when others then
      failed := failed + 1;
      if jsonb_array_length(fails) < 500 then fails := fails || jsonb_build_object('row', i, 'error', sqlerrm, 'data', row); end if;
    end;
  end loop;
  insert into public.import_jobs (file_name, source_label, campaign_name, total_rows, created_count, merged_count, failed_count, assigned_to, failed_rows, consent_confirmed, created_by)
  values (coalesce(p_meta ->> 'file_name', 'import'), p_meta ->> 'source_label', p_meta ->> 'campaign_name', i, created, merged, failed, assign_to, fails, true, actor)
  returning id into job;
  perform public._audit(actor, 'LEADS_IMPORTED', 'import_job', job::text, jsonb_build_object('created', created, 'merged', merged, 'failed', failed));
  return jsonb_build_object('job_id', job, 'total', i, 'created', created, 'merged', merged, 'failed', failed);
end $$;

-- ───────────────────────── WhatsApp ─────────────────────────
create or replace function public.crm_ingest_whatsapp(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  wa text := regexp_replace(coalesce(p ->> 'wa_id', ''), '\D', '', 'g');
  mid text := nullif(p ->> 'message_id', '');
  conv public.whatsapp_conversations%rowtype;
  lead_res jsonb; lid uuid; owner uuid; new_msg uuid; was_unread int; preview text; body text := p ->> 'body'; nm text := nullif(trim(coalesce(p ->> 'profile_name', '')), '');
  ts timestamptz := coalesce(nullif(p ->> 'timestamp', '')::timestamptz, now()); is_new_lead boolean := false;
begin
  if wa = '' then raise exception 'wa_id is required' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('wa:' || wa, 0));

  if mid is not null and exists (select 1 from public.whatsapp_messages where wa_message_id = mid) then
    return jsonb_build_object('duplicate_event', true);
  end if;

  select * into conv from public.whatsapp_conversations where wa_id = wa for update;
  if not found then
    -- First contact on this number: this is the enquiry touchpoint (later messages only append).
    lead_res := public._ingest_core(jsonb_build_object(
      'channel', 'WHATSAPP', 'acquisition_source', coalesce(p ->> 'acquisition_source', 'WHATSAPP'),
      'external_id', 'wa:' || wa, 'enquiry_type', 'whatsapp_message',
      'full_name', coalesce(nm, 'Unknown (WhatsApp +' || wa || ')'), 'mobile', '+' || wa, 'platform', p ->> 'platform',
      'campaign_name', p ->> 'campaign_name', 'campaign_id', p ->> 'campaign_id', 'ad_id', p ->> 'ad_id', 'ad_name', p ->> 'ad_name',
      'admission_year', 2027, 'consent', false, 'received_at', ts), null, true);
    lid := (lead_res ->> 'lead_id')::uuid;
    is_new_lead := coalesce((lead_res ->> 'is_new')::boolean, false);
    insert into public.whatsapp_conversations (lead_id, wa_id, profile_name) values (lid, wa, nm)
      on conflict (wa_id) do update set lead_id = coalesce(public.whatsapp_conversations.lead_id, excluded.lead_id)
      returning * into conv;
  else
    lid := conv.lead_id;
    if lid is null then
      lead_res := public._ingest_core(jsonb_build_object('channel', 'WHATSAPP', 'external_id', 'wa:' || wa, 'enquiry_type', 'whatsapp_message',
        'full_name', coalesce(nm, 'Unknown (WhatsApp +' || wa || ')'), 'mobile', '+' || wa, 'admission_year', 2027, 'received_at', ts), null, true);
      lid := (lead_res ->> 'lead_id')::uuid; update public.whatsapp_conversations set lead_id = lid where id = conv.id;
    end if;
  end if;

  was_unread := conv.unread_count;
  preview := left(coalesce(body, '[' || coalesce(p ->> 'type', 'message') || ']'), 120);
  insert into public.whatsapp_messages (conversation_id, lead_id, direction, wa_message_id, message_type, body, status, created_at)
    values (conv.id, lid, 'INBOUND', mid, coalesce(p ->> 'type', 'text'), body, 'RECEIVED', ts) returning id into new_msg;
  update public.whatsapp_conversations set last_message_at = ts, last_message_preview = preview, last_inbound_at = ts,
    unread_count = unread_count + 1, profile_name = coalesce(profile_name, nm) where id = conv.id;
  perform public._log_activity(lid, null, 'WHATSAPP_RECEIVED', 'WhatsApp message received', jsonb_build_object('message_id', new_msg));

  select assigned_to into owner from public.leads where id = lid;
  if was_unread = 0 then
    if owner is not null then perform public._notify(owner, 'WHATSAPP_MESSAGE', 'New WhatsApp message', preview, lid, '/counsellor/inbox?c=' || conv.id);
    else perform public._notify_admins('WHATSAPP_MESSAGE', 'New WhatsApp message', preview, lid, '/admin/whatsapp?c=' || conv.id); end if;
  end if;
  return jsonb_build_object('lead_id', lid, 'conversation_id', conv.id, 'message_id', new_msg, 'is_new_lead', is_new_lead, 'duplicate_event', false);
exception when unique_violation then
  return jsonb_build_object('duplicate_event', true);
end $$;

create or replace function public.crm_mark_conversation_read(p_conversation uuid) returns void
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); c public.whatsapp_conversations%rowtype;
begin
  select * into c from public.whatsapp_conversations where id = p_conversation;
  if not found or not (public.is_admin() or (c.lead_id is not null and public.can_access_lead(c.lead_id))) then raise exception 'Conversation not found or access denied' using errcode = '42501'; end if;
  update public.whatsapp_conversations set unread_count = 0 where id = p_conversation;
end $$;

-- Server-only: outbound message bookkeeping and delivery status updates.
create or replace function public.crm_record_whatsapp_outbound(p_conversation uuid, p_sender uuid, p_body text, p_template text, p_wa_message_id text, p_status text, p_error text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare c public.whatsapp_conversations%rowtype; mid uuid;
begin
  select * into c from public.whatsapp_conversations where id = p_conversation for update;
  insert into public.whatsapp_messages (conversation_id, lead_id, direction, wa_message_id, message_type, body, template_name, status, error, sent_by)
    values (p_conversation, c.lead_id, 'OUTBOUND', p_wa_message_id, case when p_template is null then 'text' else 'template' end, p_body, p_template, p_status, p_error, p_sender)
    returning id into mid;
  update public.whatsapp_conversations set last_message_at = now(), last_message_preview = left(coalesce(p_body, p_template, ''), 120) where id = p_conversation;
  if c.lead_id is not null then perform public._log_activity(c.lead_id, p_sender, 'WHATSAPP_SENT', 'WhatsApp message sent' || case when p_status = 'FAILED' then ' (failed)' else '' end, jsonb_build_object('message_id', mid)); end if;
  return mid;
end $$;

create or replace function public.crm_update_whatsapp_status(p_wa_message_id text, p_status text, p_error text default null) returns void
language sql security definer set search_path = public as $$
  update public.whatsapp_messages set status = p_status, error = coalesce(p_error, error)
   where wa_message_id = p_wa_message_id
     and array_position(array['QUEUED','SENT','DELIVERED','READ','FAILED'], p_status) >= array_position(array['QUEUED','SENT','DELIVERED','READ','FAILED'], status)  -- status only moves forward
$$;

-- Service-role-only functions: PostgREST must not let browsers call these.
revoke execute on function public._ingest_core(jsonb, uuid, boolean), public.crm_ingest_lead(jsonb), public.crm_ingest_whatsapp(jsonb),
  public.crm_record_whatsapp_outbound(uuid, uuid, text, text, text, text, text), public.crm_update_whatsapp_status(text, text, text),
  public._assign_one(uuid, uuid, uuid, text, text), public._auto_assign(uuid), public._upsert_campaign(jsonb, public.lead_source),
  public._log_activity(uuid, uuid, text, text, jsonb), public._audit(uuid, text, text, text, jsonb),
  public._notify(uuid, text, text, text, uuid, text, text), public._notify_admins(text, text, text, uuid, text, text),
  public._refresh_next_follow_up(uuid) from public, anon, authenticated;
grant execute on function public.crm_ingest_lead(jsonb), public.crm_ingest_whatsapp(jsonb),
  public.crm_record_whatsapp_outbound(uuid, uuid, text, text, text, text, text), public.crm_update_whatsapp_status(text, text, text) to service_role;
grant execute on function public.crm_create_manual_lead(jsonb, uuid), public.crm_import_rows(jsonb, jsonb), public.crm_mark_conversation_read(uuid) to authenticated;
