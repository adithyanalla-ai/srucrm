-- 0027 — Social Inbox: Instagram Direct and Facebook Messenger conversations (organic messaging), ready for WhatsApp later.
-- Additive and re-runnable. Changes no existing row. Edits no applied migration.
--   * social_accounts / social_conversations / social_messages / social_attachments / social_notes / social_events / social_reply_templates
--   * A conversation is a SOCIAL ENQUIRY, not a lead: it is visible the moment the first message arrives (no mobile number needed). A lead exists only after staff
--     convert it (crm_social_convert_to_lead -> the existing _ingest_core: duplicate detection, immutable Lead ID, assignment) or link an existing lead.
--   * Conversations are scoped per platform account + the platform's own sender id (PSID / IGSID). Students are matched only on verified contact details collected in the chat.
--   * Row-level security: administrators see everything, counsellors only conversations assigned to them. Every write goes through a SECURITY DEFINER function that re-checks it.
--   * Webhook events reuse the durable webhook_events log (providers META_INSTAGRAM / META_FACEBOOK), so the existing 5-minute recovery job retries failures.
--   * No credential is stored in the database. Attachment links are readable only by the service role (the app proxies them to authorised staff).
--   * Nothing here sends a message. Sending needs an explicit server switch (META_MESSAGING_SEND_ENABLED) and a human click.

-- ───────────────────────── 1. integration providers ─────────────────────────
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.integration_settings'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%provider%' loop
    execute format('alter table public.integration_settings drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.integration_settings add constraint integration_settings_provider_check
  check (provider in ('META_LEADS','META_MARKETING','WEBSITE','FORMSPREE','WHATSAPP','AI_CALLING','META_INSTAGRAM','META_FACEBOOK'));
insert into public.integration_settings (provider) values ('META_INSTAGRAM'), ('META_FACEBOOK') on conflict (provider) do nothing;

-- ───────────────────────── 2. tables ─────────────────────────
create table if not exists public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('INSTAGRAM', 'FACEBOOK', 'WHATSAPP')),
  external_id text not null,
  display_name text,
  username text,
  is_active boolean not null default true,
  is_test boolean not null default false,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (platform, external_id)
);

create table if not exists public.social_conversations (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.social_accounts(id) on delete restrict,
  platform text not null check (platform in ('INSTAGRAM', 'FACEBOOK', 'WHATSAPP')),
  participant_id text not null,                         -- platform-scoped sender id (PSID / IGSID): never a phone number
  participant_name text,
  participant_username text,
  thread_id text,
  status text not null default 'NEW_ENQUIRY' check (status in ('NEW_ENQUIRY','AWAITING_RESPONSE','IN_CONVERSATION','AWAITING_STUDENT_DETAILS','QUALIFIED','CONVERTED_TO_LEAD','NOT_INTERESTED','SPAM','CLOSED')),
  assigned_to uuid references public.user_profiles(id) on delete set null,
  assigned_at timestamptz,
  lead_id uuid references public.leads(id) on delete set null,
  is_test boolean not null default false,
  unread_count integer not null default 0 check (unread_count >= 0),
  awaiting_reply boolean not null default false,        -- the student wrote last and nobody has answered yet
  first_inbound_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  last_message_at timestamptz,
  last_message_preview text,
  first_response_at timestamptz,
  first_response_seconds integer,
  contact_name text, contact_mobile text, contact_email text, contact_programme text, contact_qualification text, contact_city text, contact_state text,   -- volunteered in the chat
  follow_up_at timestamptz, follow_up_note text,
  qualified_at timestamptz, converted_at timestamptz, closed_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, participant_id)
);
create index if not exists social_conv_recent_idx on public.social_conversations (last_message_at desc nulls last);
create index if not exists social_conv_assignee_idx on public.social_conversations (assigned_to, last_message_at desc);
create index if not exists social_conv_lead_idx on public.social_conversations (lead_id) where lead_id is not null;
create index if not exists social_conv_unread_idx on public.social_conversations (unread_count) where unread_count > 0;

create table if not exists public.social_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.social_conversations(id) on delete cascade,
  direction text not null check (direction in ('INBOUND', 'OUTBOUND')),
  external_message_id text,                             -- Meta message id (mid): the idempotency key
  kind text not null default 'text',
  body text,
  attachment_count integer not null default 0,
  attachments jsonb not null default '[]'::jsonb,       -- kind / name / mime only; the link itself is kept server-side
  status text not null default 'RECEIVED' check (status in ('RECEIVED','QUEUED','SENT','DELIVERED','READ','FAILED')),
  error text,
  sent_by uuid references public.user_profiles(id) on delete set null,
  template_id uuid,
  is_echo boolean not null default false,
  created_at timestamptz not null default now(),
  received_at timestamptz not null default now()
);
create unique index if not exists social_msg_external_uq on public.social_messages (external_message_id) where external_message_id is not null;
create index if not exists social_msg_conv_idx on public.social_messages (conversation_id, created_at);

create table if not exists public.social_attachments (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.social_messages(id) on delete cascade,
  idx integer not null,
  kind text not null,
  mime text, file_name text, size_bytes bigint,
  url text,
  unique (message_id, idx)
);

create table if not exists public.social_notes (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.social_conversations(id) on delete cascade,
  author_id uuid references public.user_profiles(id) on delete set null,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists social_notes_conv_idx on public.social_notes (conversation_id, created_at);

create table if not exists public.social_events (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.social_conversations(id) on delete cascade,
  actor_id uuid references public.user_profiles(id) on delete set null,
  kind text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists social_events_conv_idx on public.social_events (conversation_id, created_at);

create table if not exists public.social_reply_templates (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('welcome','admission_enquiry','programme_info','fee_enquiry','scholarship_enquiry','campus_visit','request_mobile','counselling_call','application_assistance','custom')),
  title text not null check (char_length(title) between 1 and 80),
  language text not null check (language in ('en', 'te', 'hi')),
  body text not null check (char_length(body) between 1 and 1000),
  is_active boolean not null default true,
  sort_order integer not null default 100,
  updated_by uuid references public.user_profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index if not exists social_templates_cat_lang_uq on public.social_reply_templates (category, language) where category <> 'custom';

-- history is append-only (the delete cascade of a lead-less conversation is a maintenance operation)
drop trigger if exists trg_social_notes_immutable on public.social_notes;
create trigger trg_social_notes_immutable before update or delete on public.social_notes for each row execute function public.block_mutation();
drop trigger if exists trg_social_events_immutable on public.social_events;
create trigger trg_social_events_immutable before update or delete on public.social_events for each row execute function public.block_mutation();

-- A conversation keeps its identity forever, and once linked to a student it stays linked (unless that student record is deleted by the secure deletion).
create or replace function public._social_conversation_guard() returns trigger language plpgsql as $$
begin
  if new.account_id is distinct from old.account_id or new.platform is distinct from old.platform or new.participant_id is distinct from old.participant_id then
    raise exception 'A conversation''s account and sender are permanent' using errcode = '42501';
  end if;
  if old.lead_id is not null and new.lead_id is distinct from old.lead_id and exists (select 1 from public.leads l where l.id = old.lead_id) then
    raise exception 'A conversation stays linked to its student record' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists trg_social_conversation_guard on public.social_conversations;
create trigger trg_social_conversation_guard before update on public.social_conversations for each row execute function public._social_conversation_guard();

-- ───────────────────────── 3. row-level security ─────────────────────────
alter table public.social_accounts enable row level security;
alter table public.social_conversations enable row level security;
alter table public.social_messages enable row level security;
alter table public.social_attachments enable row level security;
alter table public.social_notes enable row level security;
alter table public.social_events enable row level security;
alter table public.social_reply_templates enable row level security;
revoke all on public.social_accounts, public.social_conversations, public.social_messages, public.social_attachments, public.social_notes, public.social_events, public.social_reply_templates from public, anon, authenticated;

drop policy if exists social_accounts_admin_read on public.social_accounts;
create policy social_accounts_admin_read on public.social_accounts for select to authenticated using (public.is_admin());
drop policy if exists social_conversations_read on public.social_conversations;
create policy social_conversations_read on public.social_conversations for select to authenticated using (public.is_admin() or assigned_to = auth.uid());
drop policy if exists social_messages_read on public.social_messages;
create policy social_messages_read on public.social_messages for select to authenticated
  using (exists (select 1 from public.social_conversations c where c.id = social_messages.conversation_id));          -- the conversation's own policy decides
drop policy if exists social_notes_read on public.social_notes;
create policy social_notes_read on public.social_notes for select to authenticated
  using (exists (select 1 from public.social_conversations c where c.id = social_notes.conversation_id));
drop policy if exists social_events_read on public.social_events;
create policy social_events_read on public.social_events for select to authenticated
  using (exists (select 1 from public.social_conversations c where c.id = social_events.conversation_id));
drop policy if exists social_templates_read on public.social_reply_templates;
create policy social_templates_read on public.social_reply_templates for select to authenticated using (is_active or public.is_admin());
grant select on public.social_accounts, public.social_conversations, public.social_messages, public.social_notes, public.social_events, public.social_reply_templates to authenticated;
-- social_attachments: no client privilege at all (links are served by the app after an access check)

-- ───────────────────────── 4. starter reply templates (English, Telugu, Hindi) ─────────────────────────
insert into public.social_reply_templates (category, title, language, body, sort_order) values
 ('welcome','Welcome and introduction','en','Hello {{name}}! Welcome to Shri Rawatpura Sarkar University (SRU), Raipur. I am happy to help you with admissions, programmes and campus information. Which programme are you interested in?',10),
 ('welcome','Welcome and introduction','te','నమస్కారం {{name}}! శ్రీ రావత్‌పురా సర్కార్ విశ్వవిద్యాలయం (SRU), రాయ్‌పూర్‌కు స్వాగతం. అడ్మిషన్లు, కోర్సులు మరియు క్యాంపస్ వివరాలలో నేను మీకు సహాయం చేస్తాను. మీకు ఏ కోర్సు పట్ల ఆసక్తి ఉంది?',10),
 ('welcome','Welcome and introduction','hi','नमस्ते {{name}}! श्री रावतपुरा सरकार विश्वविद्यालय (SRU), रायपुर में आपका स्वागत है। प्रवेश, पाठ्यक्रम और कैंपस की जानकारी में मैं आपकी सहायता करूँगा/करूँगी। आप किस पाठ्यक्रम में रुचि रखते हैं?',10),
 ('admission_enquiry','Admission enquiry','en','Thank you for your interest in admissions at SRU, {{name}}. Admissions for 2027 are open. May I know your latest qualification and the programme you would like to join?',20),
 ('admission_enquiry','Admission enquiry','te','SRUలో అడ్మిషన్ల పట్ల మీ ఆసక్తికి ధన్యవాదాలు, {{name}}. 2027 అడ్మిషన్లు కొనసాగుతున్నాయి. మీ తాజా విద్యార్హత మరియు మీరు చేరాలనుకుంటున్న కోర్సు తెలియజేయగలరా?',20),
 ('admission_enquiry','Admission enquiry','hi','SRU में प्रवेश में रुचि दिखाने के लिए धन्यवाद, {{name}}। 2027 के लिए प्रवेश चल रहे हैं। कृपया अपनी नवीनतम योग्यता और जिस पाठ्यक्रम में प्रवेश लेना चाहते हैं, बताइए।',20),
 ('programme_info','Programme information','en','SRU offers a range of undergraduate and postgraduate programmes. Tell me which stream you are interested in and I will share the programme details, eligibility and duration.',30),
 ('programme_info','Programme information','te','SRU అనేక అండర్‌గ్రాడ్యుయేట్ మరియు పోస్ట్‌గ్రాడ్యుయేట్ కోర్సులను అందిస్తుంది. మీకు ఏ విభాగం ఇష్టమో చెప్పండి, కోర్సు వివరాలు, అర్హత మరియు వ్యవధి పంపిస్తాను.',30),
 ('programme_info','Programme information','hi','SRU में कई स्नातक और स्नातकोत्तर पाठ्यक्रम उपलब्ध हैं। आप किस विषय/स्ट्रीम में रुचि रखते हैं, बताइए — मैं पाठ्यक्रम का विवरण, पात्रता और अवधि साझा करूँगा/करूँगी।',30),
 ('fee_enquiry','Fee enquiry','en','Fees depend on the programme you choose. Please tell me the programme, and our counsellor will share the current fee structure with you. May I have a mobile number for a short call?',40),
 ('fee_enquiry','Fee enquiry','te','ఫీజులు మీరు ఎంచుకునే కోర్సుపై ఆధారపడి ఉంటాయి. కోర్సు పేరు చెప్పండి, మా కౌన్సిలర్ ప్రస్తుత ఫీజు వివరాలను మీకు తెలియజేస్తారు. చిన్న కాల్ కోసం మీ మొబైల్ నంబర్ ఇవ్వగలరా?',40),
 ('fee_enquiry','Fee enquiry','hi','शुल्क आपके चुने हुए पाठ्यक्रम पर निर्भर करता है। कृपया पाठ्यक्रम बताइए, हमारे काउंसलर आपको वर्तमान शुल्क संरचना बताएँगे। क्या आप छोटी कॉल के लिए अपना मोबाइल नंबर दे सकते हैं?',40),
 ('scholarship_enquiry','Scholarship enquiry','en','SRU may offer scholarships based on eligibility. Please share your qualification and marks, and our counsellor will explain what you may be eligible for.',50),
 ('scholarship_enquiry','Scholarship enquiry','te','అర్హతను బట్టి SRUలో స్కాలర్‌షిప్‌లు ఉండవచ్చు. మీ విద్యార్హత మరియు మార్కులు తెలియజేయండి, మీకు ఏవి వర్తిస్తాయో మా కౌన్సిలర్ వివరిస్తారు.',50),
 ('scholarship_enquiry','Scholarship enquiry','hi','पात्रता के आधार पर SRU में छात्रवृत्ति उपलब्ध हो सकती है। कृपया अपनी योग्यता और अंक बताइए, हमारे काउंसलर बताएँगे कि आप किसके लिए पात्र हो सकते हैं।',50),
 ('campus_visit','Campus visit','en','You are welcome to visit our campus in Raipur. Please tell me your preferred date and time, and we will arrange a campus tour and a meeting with a counsellor.',60),
 ('campus_visit','Campus visit','te','రాయ్‌పూర్‌లోని మా క్యాంపస్‌ను సందర్శించడానికి మీకు స్వాగతం. మీకు అనుకూలమైన తేదీ మరియు సమయం చెప్పండి, క్యాంపస్ టూర్ మరియు కౌన్సిలర్‌తో సమావేశం ఏర్పాటు చేస్తాము.',60),
 ('campus_visit','Campus visit','hi','रायपुर में हमारे कैंपस आने के लिए आपका स्वागत है। कृपया अपनी सुविधानुसार तारीख और समय बताइए, हम कैंपस भ्रमण और काउंसलर से मुलाकात की व्यवस्था करेंगे।',60),
 ('request_mobile','Request for mobile number','en','So that our counsellor can guide you personally, could you please share your mobile number? We will use it only for your admission enquiry.',70),
 ('request_mobile','Request for mobile number','te','మా కౌన్సిలర్ మీకు వ్యక్తిగతంగా మార్గనిర్దేశం చేయడానికి మీ మొబైల్ నంబర్ ఇవ్వగలరా? దీన్ని మీ అడ్మిషన్ విచారణ కోసం మాత్రమే ఉపయోగిస్తాము.',70),
 ('request_mobile','Request for mobile number','hi','हमारे काउंसलर आपका व्यक्तिगत मार्गदर्शन कर सकें, इसके लिए कृपया अपना मोबाइल नंबर साझा करें। इसका उपयोग केवल आपकी प्रवेश पूछताछ के लिए किया जाएगा।',70),
 ('counselling_call','Counselling call scheduling','en','Our counsellor would be happy to speak with you. Which day and time suit you for a counselling call, and which language do you prefer — English, Telugu or Hindi?',80),
 ('counselling_call','Counselling call scheduling','te','మా కౌన్సిలర్ మీతో మాట్లాడటానికి సిద్ధంగా ఉన్నారు. కౌన్సెలింగ్ కాల్‌కు మీకు ఏ రోజు, ఏ సమయం అనుకూలం? మీరు ఇష్టపడే భాష — ఇంగ్లీష్, తెలుగు లేదా హిందీ?',80),
 ('counselling_call','Counselling call scheduling','hi','हमारे काउंसलर आपसे बात करने के लिए तैयार हैं। काउंसलिंग कॉल के लिए आपको कौन-सा दिन और समय सुविधाजनक है, और आप किस भाषा में बात करना चाहेंगे — अंग्रेज़ी, तेलुगु या हिंदी?',80),
 ('application_assistance','Application assistance','en','We can help you complete your SRU application. Please keep your latest marksheet, photograph and ID proof ready, and our counsellor will guide you step by step.',90),
 ('application_assistance','Application assistance','te','మీ SRU దరఖాస్తును పూర్తి చేయడంలో మేము సహాయం చేస్తాము. దయచేసి మీ తాజా మార్క్‌షీట్, ఫోటో మరియు గుర్తింపు కార్డు సిద్ధంగా ఉంచుకోండి, మా కౌన్సిలర్ దశలవారీగా మార్గనిర్దేశం చేస్తారు.',90),
 ('application_assistance','Application assistance','hi','हम आपका SRU आवेदन पूरा करने में मदद कर सकते हैं। कृपया अपनी नवीनतम मार्कशीट, फोटो और पहचान पत्र तैयार रखें, हमारे काउंसलर चरण-दर-चरण मार्गदर्शन करेंगे।',90)
on conflict (category, language) where category <> 'custom' do nothing;

-- ───────────────────────── 5. service-role functions (the webhook path) ─────────────────────────
create or replace function public.crm_social_upsert_account(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare pl text := upper(coalesce(p ->> 'platform', '')); ext text := nullif(trim(coalesce(p ->> 'external_id', '')), ''); rid uuid;
begin
  if pl not in ('INSTAGRAM', 'FACEBOOK') or ext is null then raise exception 'A platform and an account id are required' using errcode = 'P0001'; end if;
  insert into public.social_accounts (platform, external_id, display_name, username, verified_at)
    values (pl, ext, nullif(p ->> 'display_name', ''), nullif(p ->> 'username', ''), case when coalesce((p ->> 'verified')::boolean, false) then now() end)
    on conflict (platform, external_id) do update set display_name = coalesce(nullif(p ->> 'display_name', ''), public.social_accounts.display_name),
      username = coalesce(nullif(p ->> 'username', ''), public.social_accounts.username),
      verified_at = case when coalesce((p ->> 'verified')::boolean, false) then now() else public.social_accounts.verified_at end
    returning id into rid;
  return rid;
end $$;

-- One message (or echo) from a webhook, a reply the CRM sent, or a historical import. Idempotent on the Meta message id.
create or replace function public.crm_social_ingest(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pl text := upper(coalesce(p ->> 'platform', '')); acc public.social_accounts%rowtype; part text := nullif(trim(coalesce(p ->> 'participant_id', '')), '');
  mid text := nullif(p ->> 'message_id', ''); dir text := upper(coalesce(p ->> 'direction', 'INBOUND')); ts timestamptz := coalesce(nullif(p ->> 'timestamp', '')::timestamptz, now());
  hist boolean := coalesce((p ->> 'historical')::boolean, false); c public.social_conversations%rowtype; new_conv boolean := false; mid_id uuid; att jsonb := coalesce(p -> 'attachments', '[]'::jsonb);
  a jsonb; i integer := 0; body text := nullif(p ->> 'body', ''); kind text := coalesce(nullif(p ->> 'kind', ''), 'text'); prev text; was_unread integer; st text; reopened boolean := false; nm text;
  terminal text[] := array['CONVERTED_TO_LEAD', 'NOT_INTERESTED', 'SPAM', 'CLOSED'];
begin
  if part is null then raise exception 'The sender id is missing' using errcode = 'P0001'; end if;
  if dir not in ('INBOUND', 'OUTBOUND') then raise exception 'Unknown direction' using errcode = 'P0001'; end if;
  select * into acc from public.social_accounts where platform = pl and external_id = coalesce(p ->> 'account_external_id', '') and is_active;
  if not found then raise exception 'This account is not an authorised SRU messaging account' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('social:' || acc.id::text || ':' || part, 0));
  if mid is not null and exists (select 1 from public.social_messages where external_message_id = mid) then
    return jsonb_build_object('duplicate', true);
  end if;
  nm := nullif(trim(coalesce(p ->> 'participant_name', '')), '');
  select * into c from public.social_conversations where account_id = acc.id and participant_id = part for update;
  if not found then
    insert into public.social_conversations (account_id, platform, participant_id, participant_name, participant_username, thread_id, is_test, status, created_at)
      values (acc.id, acc.platform, part, nm, nullif(p ->> 'participant_username', ''), nullif(p ->> 'thread_id', ''), acc.is_test, case when dir = 'INBOUND' then 'NEW_ENQUIRY' else 'IN_CONVERSATION' end, ts)
      returning * into c;
    new_conv := true;
  end if;
  prev := left(coalesce(body, '[' || kind || ']'), 120);
  insert into public.social_messages (conversation_id, direction, external_message_id, kind, body, attachment_count, status, is_echo, created_at)
    values (c.id, dir, mid, kind, left(body, 4000), jsonb_array_length(att), case when dir = 'INBOUND' then 'RECEIVED' else 'SENT' end, coalesce((p ->> 'is_echo')::boolean, false), ts)
    returning id into mid_id;
  for a in select * from jsonb_array_elements(att) loop
    insert into public.social_attachments (message_id, idx, kind, mime, file_name, size_bytes, url)
      values (mid_id, i, coalesce(nullif(a ->> 'kind', ''), 'file'), nullif(a ->> 'mime', ''), nullif(left(a ->> 'name', 200), ''), nullif(a ->> 'size', '')::bigint, nullif(a ->> 'url', ''));
    i := i + 1;
  end loop;
  update public.social_messages set attachments = coalesce((select jsonb_agg(jsonb_build_object('idx', x.idx, 'kind', x.kind, 'name', x.file_name, 'mime', x.mime) order by x.idx) from public.social_attachments x where x.message_id = mid_id), '[]'::jsonb) where id = mid_id;

  was_unread := c.unread_count; st := c.status;
  if dir = 'INBOUND' then
    if not hist and st in ('IN_CONVERSATION', 'AWAITING_STUDENT_DETAILS', 'CLOSED', 'NOT_INTERESTED') then st := 'AWAITING_RESPONSE'; reopened := c.status in ('CLOSED', 'NOT_INTERESTED'); end if;
    update public.social_conversations set status = st, unread_count = unread_count + case when hist then 0 else 1 end,
        awaiting_reply = case when hist then awaiting_reply else not (st = any (terminal)) end,
        closed_at = case when reopened then null else closed_at end,
        first_inbound_at = least(coalesce(first_inbound_at, ts), ts), last_inbound_at = greatest(coalesce(last_inbound_at, ts), ts),
        last_message_at = greatest(coalesce(last_message_at, ts), ts), last_message_preview = case when last_message_at is null or ts >= last_message_at then prev else last_message_preview end,
        participant_name = coalesce(participant_name, nm), participant_username = coalesce(participant_username, nullif(p ->> 'participant_username', '')), thread_id = coalesce(thread_id, nullif(p ->> 'thread_id', ''))
      where id = c.id;
  else
    if not hist and st in ('NEW_ENQUIRY', 'AWAITING_RESPONSE') then st := 'IN_CONVERSATION'; end if;
    update public.social_conversations set status = st, awaiting_reply = case when hist then awaiting_reply else false end,
        last_outbound_at = greatest(coalesce(last_outbound_at, ts), ts), last_message_at = greatest(coalesce(last_message_at, ts), ts),
        last_message_preview = case when last_message_at is null or ts >= last_message_at then prev else last_message_preview end,
        first_response_at = case when first_response_at is null and first_inbound_at is not null and ts >= first_inbound_at then ts else first_response_at end,
        first_response_seconds = case when first_response_at is null and first_inbound_at is not null and ts >= first_inbound_at then greatest(0, extract(epoch from (ts - first_inbound_at))::integer) else first_response_seconds end,
        thread_id = coalesce(thread_id, nullif(p ->> 'thread_id', ''))
      where id = c.id;
  end if;

  if dir = 'INBOUND' and not hist and not acc.is_test then
    if new_conv then
      perform public._notify_admins('SOCIAL_NEW', 'New ' || initcap(lower(acc.platform)) || ' enquiry', coalesce(nm, 'A new sender') || ' sent a message', null, '/admin/social-inbox?c=' || c.id::text, 'soc:' || c.id::text);
    elsif reopened and c.assigned_to is null then
      perform public._notify_admins('SOCIAL_RETURNED', 'Student wrote again', coalesce(c.participant_name, 'A student') || ' returned on ' || initcap(lower(acc.platform)), null, '/admin/social-inbox?c=' || c.id::text);
    end if;
    if c.assigned_to is not null and was_unread = 0 then
      perform public._notify(c.assigned_to, 'SOCIAL_MESSAGE', 'New ' || initcap(lower(acc.platform)) || ' message', coalesce(c.participant_name, 'A student') || ': ' || prev, null, '/counsellor/social-inbox?c=' || c.id::text);
    end if;
  end if;
  return jsonb_build_object('duplicate', false, 'conversation_id', c.id, 'message_id', mid_id, 'new_conversation', new_conv, 'needs_profile', c.participant_name is null and nm is null);
end $$;

-- Delivery / read receipts for messages WE sent. A status only ever moves forward.
create or replace function public.crm_social_receipt(p jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare pl text := upper(coalesce(p ->> 'platform', '')); acc public.social_accounts%rowtype; c public.social_conversations%rowtype; k text := lower(coalesce(p ->> 'kind', '')); n integer := 0; wm timestamptz := nullif(p ->> 'watermark', '')::timestamptz;
        mids text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p -> 'message_ids', '[]'::jsonb))), '{}');
begin
  select * into acc from public.social_accounts where platform = pl and external_id = coalesce(p ->> 'account_external_id', '') and is_active;
  if not found then return 0; end if;
  select * into c from public.social_conversations where account_id = acc.id and participant_id = coalesce(p ->> 'participant_id', '');
  if not found then return 0; end if;
  if k = 'read' then
    update public.social_messages set status = 'READ' where conversation_id = c.id and direction = 'OUTBOUND' and status in ('SENT', 'DELIVERED')
       and ((wm is not null and created_at <= wm) or external_message_id = any (mids));
  elsif k = 'delivery' then
    update public.social_messages set status = 'DELIVERED' where conversation_id = c.id and direction = 'OUTBOUND' and status = 'SENT'
       and ((wm is not null and created_at <= wm) or external_message_id = any (mids));
  else return 0; end if;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.crm_social_set_profile(p_conversation uuid, p_name text, p_username text) returns void
language sql security definer set search_path = public as $$
  update public.social_conversations set participant_name = coalesce(nullif(trim(p_name), ''), participant_name), participant_username = coalesce(nullif(trim(p_username), ''), participant_username)
   where id = p_conversation and (participant_name is null or participant_username is null)
$$;

-- A reply sent from the CRM (or its failure). Called by the server after the Graph API answered; never by the browser.
create or replace function public.crm_social_record_outbound(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.social_conversations%rowtype; sender uuid := nullif(p ->> 'sender', '')::uuid; stt text := upper(coalesce(p ->> 'status', 'SENT')); mid text := nullif(p ->> 'message_id', ''); body text := nullif(p ->> 'body', '');
        ex public.social_messages%rowtype; mid_id uuid; ts timestamptz := now(); prev text;
begin
  if stt not in ('SENT', 'FAILED') then raise exception 'Unknown status' using errcode = 'P0001'; end if;
  select * into c from public.social_conversations where id = (p ->> 'conversation_id')::uuid for update;
  if not found then raise exception 'Conversation not found' using errcode = 'P0001'; end if;
  if c.is_test and stt = 'SENT' then raise exception 'Test conversations never send real messages' using errcode = 'P0001'; end if;
  if mid is not null then select * into ex from public.social_messages where external_message_id = mid; end if;
  if ex.id is not null then                                        -- the webhook echo of this very message arrived first: attribute it to the sender
    update public.social_messages set sent_by = coalesce(sent_by, sender), template_id = coalesce(template_id, nullif(p ->> 'template_id', '')::uuid) where id = ex.id;
    mid_id := ex.id;
  else
    prev := left(coalesce(body, '[message]'), 120);
    insert into public.social_messages (conversation_id, direction, external_message_id, kind, body, status, error, sent_by, template_id, created_at)
      values (c.id, 'OUTBOUND', mid, 'text', body, stt, left(nullif(p ->> 'error', ''), 300), sender, nullif(p ->> 'template_id', '')::uuid, ts) returning id into mid_id;
    if stt = 'SENT' then
      update public.social_conversations set status = case when status in ('NEW_ENQUIRY', 'AWAITING_RESPONSE') then 'IN_CONVERSATION' else status end, awaiting_reply = false,
          last_outbound_at = ts, last_message_at = ts, last_message_preview = prev,
          first_response_at = case when first_response_at is null and first_inbound_at is not null then ts else first_response_at end,
          first_response_seconds = case when first_response_at is null and first_inbound_at is not null then greatest(0, extract(epoch from (ts - first_inbound_at))::integer) else first_response_seconds end
        where id = c.id;
    end if;
  end if;
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, sender, case when stt = 'SENT' then 'REPLY_SENT' else 'REPLY_FAILED' end, jsonb_build_object('message', mid_id));
  perform public._audit(sender, case when stt = 'SENT' then 'SOCIAL_REPLY_SENT' else 'SOCIAL_REPLY_FAILED' end, 'social_conversation', c.id::text, jsonb_build_object('platform', c.platform, 'message', mid_id));
  return jsonb_build_object('message_id', mid_id, 'status', stt);
end $$;

create or replace function public.crm_social_attachment_get(p_message uuid, p_idx integer) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('url', a.url, 'kind', a.kind, 'mime', a.mime, 'name', a.file_name) from public.social_attachments a where a.message_id = p_message and a.idx = p_idx
$$;

-- ───────────────────────── 6. staff functions (permissions re-checked here, not only in the app) ─────────────────────────
create or replace function public._social_conv_for(p_conv uuid, p_actor uuid, p_admin boolean) returns public.social_conversations
language plpgsql stable security definer set search_path = public as $$
declare c public.social_conversations%rowtype;
begin
  select * into c from public.social_conversations where id = p_conv;
  if not found or (not p_admin and c.assigned_to is distinct from p_actor) then raise exception 'Conversation not found or access denied' using errcode = '42501'; end if;
  return c;
end $$;

create or replace function public.crm_social_mark_read(p_conv uuid) returns void
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); c public.social_conversations;
begin
  c := public._social_conv_for(p_conv, actor, public.is_admin());
  update public.social_conversations set unread_count = 0 where id = c.id and unread_count > 0;
  update public.notifications set is_read = true, read_at = now() where user_id = actor and not is_read and kind in ('SOCIAL_NEW', 'SOCIAL_MESSAGE', 'SOCIAL_RETURNED') and link like '%' || c.id::text;
end $$;

create or replace function public.crm_social_set_status(p_conv uuid, p_status text, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); c public.social_conversations; s text := upper(coalesce(p_status, ''));
begin
  c := public._social_conv_for(p_conv, actor, public.is_admin());
  if s not in ('NEW_ENQUIRY','AWAITING_RESPONSE','IN_CONVERSATION','AWAITING_STUDENT_DETAILS','QUALIFIED','NOT_INTERESTED','SPAM','CLOSED') then
    raise exception 'Choose a valid status. A conversation becomes "Converted to Lead" only when a lead is created or linked.' using errcode = 'P0001';
  end if;
  if c.lead_id is not null and s in ('NEW_ENQUIRY', 'SPAM') then raise exception 'This conversation is linked to a student record and cannot be marked %.', lower(replace(s, '_', ' ')) using errcode = 'P0001'; end if;
  update public.social_conversations set status = case when c.lead_id is not null and s in ('QUALIFIED', 'IN_CONVERSATION', 'AWAITING_RESPONSE', 'AWAITING_STUDENT_DETAILS') then 'CONVERTED_TO_LEAD' else s end,
      awaiting_reply = (s = 'AWAITING_RESPONSE'), qualified_at = case when s = 'QUALIFIED' then coalesce(qualified_at, now()) else qualified_at end,
      closed_at = case when s in ('CLOSED', 'NOT_INTERESTED', 'SPAM') then now() else null end, version = version + 1
    where id = c.id;
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, actor, 'STATUS_CHANGED', jsonb_build_object('from', c.status, 'to', s, 'note', left(p_note, 300)));
  perform public._audit(actor, 'SOCIAL_STATUS_CHANGED', 'social_conversation', c.id::text, jsonb_build_object('from', c.status, 'to', s));
  return jsonb_build_object('status', s);
end $$;

create or replace function public.crm_social_assign(p_conv uuid, p_counsellor uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); c public.social_conversations; t public.user_profiles%rowtype;
begin
  select * into c from public.social_conversations where id = p_conv for update;
  if not found then raise exception 'Conversation not found' using errcode = 'P0001'; end if;
  if p_counsellor is not null then
    select * into t from public.user_profiles where id = p_counsellor;
    if not found or t.role <> 'COUNSELLOR' or not t.is_active then raise exception 'Choose an active counsellor' using errcode = 'P0001'; end if;
  end if;
  update public.social_conversations set assigned_to = p_counsellor, assigned_at = case when p_counsellor is null then null else now() end, version = version + 1 where id = c.id;
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, actor, case when c.assigned_to is null then 'ASSIGNED' when p_counsellor is null then 'UNASSIGNED' else 'REASSIGNED' end,
    jsonb_build_object('from', c.assigned_to, 'to', p_counsellor));
  perform public._audit(actor, 'SOCIAL_ASSIGNED', 'social_conversation', c.id::text, jsonb_build_object('from', c.assigned_to, 'to', p_counsellor));
  if p_counsellor is not null and p_counsellor is distinct from c.assigned_to then
    perform public._notify(p_counsellor, 'SOCIAL_ASSIGNED', 'Social conversation assigned', coalesce(c.participant_name, 'A student') || ' on ' || initcap(lower(c.platform)), null, '/counsellor/social-inbox?c=' || c.id::text);
  end if;
  return jsonb_build_object('assigned_to', p_counsellor);
end $$;

create or replace function public.crm_social_add_note(p_conv uuid, p_body text) returns uuid
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); c public.social_conversations; b text := nullif(trim(coalesce(p_body, '')), ''); nid uuid;
begin
  c := public._social_conv_for(p_conv, actor, public.is_admin());
  if b is null then raise exception 'Write a note first' using errcode = 'P0001'; end if;
  if char_length(b) > 2000 then raise exception 'Notes are limited to 2000 characters' using errcode = 'P0001'; end if;
  insert into public.social_notes (conversation_id, author_id, body) values (c.id, actor, b) returning id into nid;
  return nid;
end $$;

-- Details the student volunteered in the chat. Nothing is assumed from the platform: Meta does not give us a phone number or e-mail.
create or replace function public.crm_social_update_contact(p_conv uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); c public.social_conversations; mob text; em text;
begin
  c := public._social_conv_for(p_conv, actor, public.is_admin());
  if nullif(trim(coalesce(p ->> 'mobile', '')), '') is not null then
    mob := public._norm_mobile(p ->> 'mobile');
    if mob is null then raise exception 'Enter a valid 10-digit Indian mobile number' using errcode = 'P0001'; end if;
  end if;
  em := nullif(lower(trim(coalesce(p ->> 'email', ''))), '');
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address or leave it blank' using errcode = 'P0001'; end if;
  update public.social_conversations set
      contact_name = case when p ? 'full_name' then nullif(left(trim(p ->> 'full_name'), 120), '') else contact_name end,
      contact_mobile = case when p ? 'mobile' then mob else contact_mobile end,
      contact_email = case when p ? 'email' then em else contact_email end,
      contact_programme = case when p ? 'programme' then nullif(left(trim(p ->> 'programme'), 120), '') else contact_programme end,
      contact_qualification = case when p ? 'qualification' then nullif(left(trim(p ->> 'qualification'), 120), '') else contact_qualification end,
      contact_city = case when p ? 'city' then nullif(left(trim(p ->> 'city'), 80), '') else contact_city end,
      contact_state = case when p ? 'state' then nullif(left(trim(p ->> 'state'), 80), '') else contact_state end,
      version = version + 1
    where id = c.id;
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, actor, 'CONTACT_UPDATED', jsonb_build_object('fields', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(p) k)));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.crm_social_set_followup(p_conv uuid, p_at timestamptz, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); c public.social_conversations; l public.leads%rowtype; fid uuid;
begin
  c := public._social_conv_for(p_conv, actor, public.is_admin());
  if p_at is not null and p_at < now() - interval '5 minutes' then raise exception 'Choose a follow-up time in the future' using errcode = 'P0001'; end if;
  update public.social_conversations set follow_up_at = p_at, follow_up_note = left(nullif(trim(coalesce(p_note, '')), ''), 300), version = version + 1 where id = c.id;
  if p_at is not null and c.lead_id is not null then                                                     -- the student already exists: it joins the normal follow-up queue
    select * into l from public.leads where id = c.lead_id and deleted_at is null;
    if found then
      insert into public.follow_ups (lead_id, counsellor_id, type, scheduled_at, priority, notes, created_by)
        values (l.id, coalesce(l.assigned_to, actor), 'PHONE_CALL', p_at, 'MEDIUM', left(coalesce(nullif(trim(p_note), ''), 'Follow up on the social conversation'), 500), actor) returning id into fid;
    end if;
  end if;
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, actor, 'FOLLOW_UP_SET', jsonb_build_object('at', p_at, 'follow_up', fid));
  return jsonb_build_object('follow_up_at', p_at, 'follow_up_id', fid);
end $$;

-- Leads the actor may see that share the volunteered mobile / e-mail with this conversation (never other counsellors' students for a counsellor).
create or replace function public.crm_social_match_candidates(p_conv uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); c public.social_conversations;
begin
  c := public._social_conv_for(p_conv, actor, adm);
  return coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'lead_code', l.lead_code, 'full_name', l.full_name, 'mobile', l.mobile, 'email', l.email, 'programme', l.programme, 'stage', l.stage,
            'matched_on', array_remove(array[case when c.contact_mobile is not null and (l.mobile = c.contact_mobile or l.alternate_mobile = c.contact_mobile) then 'mobile' end,
                                             case when c.contact_email is not null and lower(l.email) = lower(c.contact_email) then 'email' end], null)) order by l.created_at)
      from (select * from public.leads x where x.deleted_at is null and x.is_synthetic = c.is_test and (adm or x.assigned_to = actor)
              and ((c.contact_mobile is not null and (x.mobile = c.contact_mobile or x.alternate_mobile = c.contact_mobile)) or (c.contact_email is not null and lower(x.email) = lower(c.contact_email)))
            order by x.created_at limit 5) l), '[]'::jsonb);
end $$;

create or replace function public.crm_social_convert_to_lead(p_conv uuid, p_details jsonb default '{}'::jsonb, p_assign_to uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  actor uuid := public._require_active(); adm boolean := public.is_admin(); c public.social_conversations; d jsonb := coalesce(p_details, '{}'::jsonb); nm text; mob text; em text;
  r jsonb; lid uuid; ld public.leads%rowtype; t public.user_profiles%rowtype; is_new boolean; owner uuid;
begin
  c := public._social_conv_for(p_conv, actor, adm);
  select * into c from public.social_conversations where id = p_conv for update;
  if c.lead_id is not null then
    return jsonb_build_object('created', false, 'already_linked', true, 'lead_id', c.lead_id, 'lead_code', (select lead_code from public.leads where id = c.lead_id));
  end if;
  if c.status = 'SPAM' then raise exception 'A conversation marked as spam cannot be converted. Change its status first.' using errcode = 'P0001'; end if;
  nm := nullif(regexp_replace(trim(coalesce(d ->> 'full_name', c.contact_name, c.participant_name, '')), '\s+', ' ', 'g'), '');
  if nm is null or char_length(nm) < 2 then raise exception 'Enter the student''s full name' using errcode = 'P0001'; end if;
  mob := public._norm_mobile(coalesce(nullif(d ->> 'mobile', ''), c.contact_mobile));
  if mob is null then raise exception 'A valid 10-digit mobile number is needed so a counsellor can call the student. Ask the student for it in the chat first.' using errcode = 'P0001'; end if;
  em := nullif(lower(trim(coalesce(nullif(d ->> 'email', ''), c.contact_email, ''))), '');
  if em is not null and em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email address or leave it blank' using errcode = 'P0001'; end if;
  if not adm and p_assign_to is not null then raise exception 'Only an administrator can choose the counsellor' using errcode = '42501'; end if;
  if p_assign_to is not null then
    select * into t from public.user_profiles where id = p_assign_to;
    if not found or t.role <> 'COUNSELLOR' or not t.is_active then raise exception 'Choose an active counsellor' using errcode = 'P0001'; end if;
  end if;
  r := public._ingest_core(jsonb_build_object('channel', 'META', 'acquisition_source', 'META', 'platform', lower(c.platform), 'external_id', 'social:' || c.id::text, 'enquiry_type', 'social_message',
        'full_name', nm, 'mobile', mob, 'email', coalesce(em, ''), 'programme', coalesce(nullif(d ->> 'programme', ''), c.contact_programme, ''), 'qualification', coalesce(nullif(d ->> 'qualification', ''), c.contact_qualification, ''),
        'state', coalesce(nullif(d ->> 'state', ''), c.contact_state, ''), 'district', coalesce(nullif(d ->> 'city', ''), c.contact_city, ''), 'preferred_language', coalesce(d ->> 'preferred_language', ''),
        'admission_year', 2027, 'consent', false, 'is_synthetic', c.is_test, 'received_at', coalesce(c.first_inbound_at, c.created_at)),
        actor, adm and p_assign_to is null and c.assigned_to is null);
  lid := (r ->> 'lead_id')::uuid; is_new := coalesce((r ->> 'is_new')::boolean, false);
  select * into ld from public.leads where id = lid;
  if not is_new and not adm and ld.assigned_to is distinct from actor then      -- the student already exists under another counsellor: refuse and roll back the touchpoint
    raise exception 'A student with these contact details already exists and is handled by someone else. Ask an administrator to link this conversation.' using errcode = 'P0001';
  end if;
  if is_new then
    if not adm then
      insert into public.lead_assignments (lead_id, assigned_to, assigned_by, method, reason) values (lid, actor, actor, 'MANUAL', 'Converted from a social conversation');
      update public.leads set assigned_to = actor, assigned_at = now(), assigned_by = actor, version = version + 1 where id = lid;
    elsif p_assign_to is not null then perform public._assign_one(lid, p_assign_to, actor, 'MANUAL', 'Assigned when converted from a social conversation');
    elsif c.assigned_to is not null then perform public._assign_one(lid, c.assigned_to, actor, 'MANUAL', 'Assigned with the social conversation');
    end if;
  end if;
  select assigned_to into owner from public.leads where id = lid;
  update public.social_conversations set lead_id = lid, status = 'CONVERTED_TO_LEAD', converted_at = now(), awaiting_reply = false, assigned_to = coalesce(assigned_to, owner), assigned_at = coalesce(assigned_at, case when owner is not null then now() end),
      contact_name = nm, contact_mobile = mob, contact_email = em, version = version + 1 where id = c.id;
  perform public._log_activity(lid, actor, 'SOCIAL_CONVERTED', 'Created from an ' || initcap(lower(c.platform)) || ' conversation', jsonb_build_object('conversation', c.id, 'matched', not is_new));
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, actor, 'CONVERTED', jsonb_build_object('lead', lid, 'matched_existing', not is_new));
  perform public._audit(actor, 'SOCIAL_CONVERTED_TO_LEAD', 'social_conversation', c.id::text, jsonb_build_object('lead_id', lid, 'matched_existing', not is_new, 'flagged_for_review', coalesce((r ->> 'flagged_for_review')::boolean, false)));
  return jsonb_build_object('created', is_new, 'matched', not is_new, 'lead_id', lid, 'lead_code', ld.lead_code, 'flagged_for_review', coalesce((r ->> 'flagged_for_review')::boolean, false));
end $$;

create or replace function public.crm_social_link_lead(p_conv uuid, p_lead uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin(); c public.social_conversations; l public.leads%rowtype;
begin
  c := public._social_conv_for(p_conv, actor, adm);
  select * into c from public.social_conversations where id = p_conv for update;
  if c.lead_id is not null then raise exception 'This conversation is already linked to a student record' using errcode = 'P0001'; end if;
  select * into l from public.leads where id = p_lead and deleted_at is null;
  if not found or (not adm and l.assigned_to is distinct from actor) then raise exception 'Student not found or access denied' using errcode = '42501'; end if;
  if l.is_synthetic is distinct from c.is_test then raise exception 'Test and production records cannot be linked' using errcode = 'P0001'; end if;
  update public.social_conversations set lead_id = l.id, status = 'CONVERTED_TO_LEAD', converted_at = now(), awaiting_reply = false, assigned_to = coalesce(assigned_to, l.assigned_to), assigned_at = coalesce(assigned_at, case when l.assigned_to is not null then now() end), version = version + 1 where id = c.id;
  update public.leads set email = coalesce(email, c.contact_email), state = coalesce(state, c.contact_state), district = coalesce(district, c.contact_city), qualification = coalesce(qualification, c.contact_qualification),
         programme = coalesce(programme, c.contact_programme), version = version + 1 where id = l.id;
  perform public._log_activity(l.id, actor, 'SOCIAL_LINKED', 'Linked an ' || initcap(lower(c.platform)) || ' conversation to this student', jsonb_build_object('conversation', c.id));
  insert into public.social_events (conversation_id, actor_id, kind, details) values (c.id, actor, 'LINKED', jsonb_build_object('lead', l.id));
  perform public._audit(actor, 'SOCIAL_LINKED_TO_LEAD', 'social_conversation', c.id::text, jsonb_build_object('lead_id', l.id));
  return jsonb_build_object('lead_id', l.id, 'lead_code', l.lead_code);
end $$;

-- ───────────────────────── 7. saved reply templates (administrators) ─────────────────────────
create or replace function public.crm_social_template_save(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare actor uuid := public._require_admin(); tid uuid := nullif(p ->> 'id', '')::uuid; cat text := coalesce(nullif(p ->> 'category', ''), 'custom'); lang text := coalesce(p ->> 'language', 'en');
begin
  if lang not in ('en', 'te', 'hi') then raise exception 'Choose English, Telugu or Hindi' using errcode = 'P0001'; end if;
  if char_length(trim(coalesce(p ->> 'body', ''))) not between 1 and 1000 then raise exception 'A template needs 1 to 1000 characters' using errcode = 'P0001'; end if;
  if tid is null then
    insert into public.social_reply_templates (category, title, language, body, is_active, sort_order, updated_by) values (cat, left(trim(coalesce(p ->> 'title', 'Untitled')), 80), lang, trim(p ->> 'body'),
      coalesce((p ->> 'is_active')::boolean, true), coalesce((p ->> 'sort_order')::integer, 100), actor) returning id into tid;
  else
    update public.social_reply_templates set title = coalesce(left(trim(p ->> 'title'), 80), title), body = trim(p ->> 'body'), is_active = coalesce((p ->> 'is_active')::boolean, is_active),
        sort_order = coalesce((p ->> 'sort_order')::integer, sort_order), updated_by = actor, updated_at = now() where id = tid;
    if not found then raise exception 'Template not found' using errcode = 'P0001'; end if;
  end if;
  perform public._audit(actor, 'SOCIAL_TEMPLATE_SAVED', 'social_template', tid::text, jsonb_build_object('category', cat, 'language', lang));
  return tid;
end $$;

-- ───────────────────────── 8. dashboard / sidebar numbers ─────────────────────────
create or replace function public.crm_social_stats(p_from timestamptz default null, p_to timestamptz default null, p_scope text default 'PRODUCTION') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare actor uuid := public._require_active(); adm boolean := public.is_admin();
begin
  return (select jsonb_build_object(
    'total', count(*) filter (where c.first_inbound_at is not null and c.status <> 'SPAM' and (p_from is null or c.created_at >= p_from) and (p_to is null or c.created_at <= p_to)),
    'instagram', count(*) filter (where c.platform = 'INSTAGRAM' and c.first_inbound_at is not null and c.status <> 'SPAM' and (p_from is null or c.created_at >= p_from) and (p_to is null or c.created_at <= p_to)),
    'facebook', count(*) filter (where c.platform = 'FACEBOOK' and c.first_inbound_at is not null and c.status <> 'SPAM' and (p_from is null or c.created_at >= p_from) and (p_to is null or c.created_at <= p_to)),
    'unread', count(*) filter (where c.unread_count > 0),
    'unassigned', count(*) filter (where c.assigned_to is null and c.status not in ('SPAM', 'CLOSED', 'NOT_INTERESTED', 'CONVERTED_TO_LEAD')),
    'awaiting_response', count(*) filter (where c.awaiting_reply),
    'qualified', count(*) filter (where c.status = 'QUALIFIED'),
    'converted', count(*) filter (where c.status = 'CONVERTED_TO_LEAD' and c.lead_id is not null and (p_from is null or c.converted_at >= p_from) and (p_to is null or c.converted_at <= p_to)),
    'avg_first_response_seconds', (select round(avg(x.first_response_seconds))::integer from public.social_conversations x
        where x.first_response_seconds is not null and public._scope_ok(x.is_test, p_scope) and (adm or x.assigned_to = actor) and (p_from is null or x.first_inbound_at >= p_from) and (p_to is null or x.first_inbound_at <= p_to)))
    from public.social_conversations c where public._scope_ok(c.is_test, p_scope) and (adm or c.assigned_to = actor));
end $$;

create or replace function public.crm_social_unread_count(p_scope text default 'PRODUCTION') returns integer
language sql stable security definer set search_path = public as $$
  select count(*)::integer from public.social_conversations c where c.unread_count > 0 and public._scope_ok(c.is_test, p_scope) and (public.is_admin() or c.assigned_to = auth.uid())
$$;

-- Administrator view for the integration cards (counts only; no message content).
create or replace function public.crm_social_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return jsonb_build_object(
    'accounts', coalesce((select jsonb_agg(jsonb_build_object('platform', a.platform, 'external_id', a.external_id, 'display_name', a.display_name, 'username', a.username, 'is_active', a.is_active, 'is_test', a.is_test, 'verified_at', a.verified_at)) from public.social_accounts a), '[]'::jsonb),
    'platforms', coalesce((select jsonb_object_agg(x.platform, jsonb_build_object('conversations', x.convs, 'unread', x.unread, 'last_inbound_at', x.last_in, 'last_message_at', x.last_msg))
        from (select c.platform, count(*) convs, count(*) filter (where c.unread_count > 0) unread, max(c.last_inbound_at) last_in, max(c.last_message_at) last_msg from public.social_conversations c where not c.is_test group by c.platform) x), '{}'::jsonb));
end $$;

-- ───────────────────────── 9. privileges ─────────────────────────
revoke all on function public._social_conversation_guard(), public._social_conv_for(uuid, uuid, boolean),
  public.crm_social_upsert_account(jsonb), public.crm_social_ingest(jsonb), public.crm_social_receipt(jsonb), public.crm_social_set_profile(uuid, text, text), public.crm_social_record_outbound(jsonb), public.crm_social_attachment_get(uuid, integer),
  public.crm_social_mark_read(uuid), public.crm_social_set_status(uuid, text, text), public.crm_social_assign(uuid, uuid), public.crm_social_add_note(uuid, text), public.crm_social_update_contact(uuid, jsonb),
  public.crm_social_set_followup(uuid, timestamptz, text), public.crm_social_match_candidates(uuid), public.crm_social_convert_to_lead(uuid, jsonb, uuid), public.crm_social_link_lead(uuid, uuid),
  public.crm_social_template_save(jsonb), public.crm_social_stats(timestamptz, timestamptz, text), public.crm_social_unread_count(text), public.crm_social_overview()
  from public, anon, authenticated, service_role;
grant execute on function public.crm_social_upsert_account(jsonb), public.crm_social_ingest(jsonb), public.crm_social_receipt(jsonb), public.crm_social_set_profile(uuid, text, text), public.crm_social_record_outbound(jsonb), public.crm_social_attachment_get(uuid, integer) to service_role;
grant execute on function public.crm_social_mark_read(uuid), public.crm_social_set_status(uuid, text, text), public.crm_social_assign(uuid, uuid), public.crm_social_add_note(uuid, text), public.crm_social_update_contact(uuid, jsonb),
  public.crm_social_set_followup(uuid, timestamptz, text), public.crm_social_match_candidates(uuid), public.crm_social_convert_to_lead(uuid, jsonb, uuid), public.crm_social_link_lead(uuid, uuid),
  public.crm_social_template_save(jsonb), public.crm_social_stats(timestamptz, timestamptz, text), public.crm_social_unread_count(text), public.crm_social_overview() to authenticated;
-- the webhook route checks that an event comes from a registered, active SRU account
grant select on public.social_accounts to service_role;
-- the recovery job (webhook-retries) and the integration cards run as the service role: counts of failed / pending events per provider need read access to the durable log (already granted in 0010)

-- realtime: the inbox and the dashboard update without a reload (row-level security still applies to every event)
do $$ declare t text; begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['social_conversations', 'social_messages'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        begin execute format('alter publication supabase_realtime add table public.%I', t); exception when others then null; end;
      end if;
    end loop;
  end if;
end $$;

-- ───────────────────────── 10. secure lead deletion: a linked social conversation counts as communication history (needs the explicit confirmation) ─────────────────────────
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
        case when exists (select 1 from public.social_conversations sc where sc.lead_id = l.id) then 'a linked Instagram / Facebook conversation' end,
        case when exists (select 1 from public.lead_status_history s where s.lead_id = l.id and s.previous_stage is not null and coalesce(s.note, '') not like 'Status set by bulk import%') then 'status changes' end
      ], null) as act) h
  where l.id = any (p_ids) and l.deleted_at is null
$$;
revoke all on function public._lead_delete_classify(uuid[], text) from public, anon, authenticated, service_role;


-- ───────────────────────── 11. repeat-enquiry wording ─────────────────────────
-- _ingest_core (0023) is redefined unchanged except for the activity label: Instagram / Facebook Messenger enquiries are no longer described as "Meta Lead Ads".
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
  src_label := case ch when 'META' then (case when lower(coalesce(p ->> 'enquiry_type', '')) = 'social_message' and lower(coalesce(p ->> 'platform', '')) = 'instagram' then 'an Instagram message' when lower(coalesce(p ->> 'enquiry_type', '')) = 'social_message' and lower(coalesce(p ->> 'platform', '')) = 'facebook' then 'a Facebook Messenger message' else 'Meta Lead Ads' end) when 'WEBSITE' then 'the website' when 'WHATSAPP' then 'WhatsApp' when 'MANUAL' then 'a manual entry' else 'an import' end;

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

notify pgrst, 'reload schema';
