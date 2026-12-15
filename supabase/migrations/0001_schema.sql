-- SRU Admissions CRM — core schema
-- Run migrations in order (0001 → 0006) with `supabase db push` or the Supabase SQL editor.

create extension if not exists pg_trgm with schema extensions;

-- ───────────────────────── Enums ─────────────────────────
create type public.user_role as enum ('ADMIN', 'COUNSELLOR');
create type public.lead_stage as enum (
  'NEW_LEAD','CONTACTED','INTERESTED','QUALIFIED','COUNSELLING_SCHEDULED','COUNSELLING_COMPLETED',
  'APPLICATION_STARTED','APPLICATION_SUBMITTED','ADMISSION_PROCESSING','ADMISSION_CONFIRMED',
  'NOT_INTERESTED','NOT_ELIGIBLE','INVALID_LEAD','CLOSED'
);
create type public.lead_source as enum ('META','WEBSITE','WHATSAPP','MANUAL','IMPORT');
create type public.call_outcome as enum (
  'CONNECTED','NOT_ANSWERED','BUSY','SWITCHED_OFF','WRONG_NUMBER','CALLBACK_REQUESTED',
  'PARENT_DISCUSSION_REQUIRED','MORE_INFORMATION_REQUESTED','WHATSAPP_FOLLOWUP_REQUIRED'
);
create type public.lead_priority as enum ('LOW','MEDIUM','HIGH','URGENT');
create type public.follow_up_type as enum (
  'PHONE_CALL','WHATSAPP_MESSAGE','STUDENT_COUNSELLING','PARENT_COUNSELLING',
  'APPLICATION_REMINDER','DOCUMENT_FOLLOW_UP','ADMISSION_FOLLOW_UP'
);
create type public.follow_up_status as enum ('PENDING','COMPLETED','CANCELLED');
create type public.verification_status as enum ('NOT_STARTED','PENDING','VERIFIED','REJECTED');
create type public.integration_status as enum ('CONNECTED','NOT_CONFIGURED','PERMISSION_REQUIRED','CONNECTION_ERROR');
create type public.webhook_status as enum ('RECEIVED','PROCESSING','PROCESSED','FAILED','IGNORED');

create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ───────────────────────── user_profiles ─────────────────────────
create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null,
  phone text,
  role public.user_role not null default 'COUNSELLOR',
  is_active boolean not null default true,
  is_available boolean not null default true,
  daily_capacity integer not null default 50 check (daily_capacity >= 0),
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_user_profiles_updated before update on public.user_profiles for each row execute function public.set_updated_at();
create index user_profiles_role_idx on public.user_profiles (role, is_active);

-- ───────────────────────── campaigns ─────────────────────────
create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  source public.lead_source not null,
  platform text,                       -- facebook | instagram | google | ...
  external_campaign_id text,
  name text not null,
  external_adset_id text,
  adset_name text,
  external_ad_id text,
  ad_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index campaigns_external_uq on public.campaigns (source, coalesce(external_campaign_id, ''), coalesce(external_ad_id, ''), name);
create trigger trg_campaigns_updated before update on public.campaigns for each row execute function public.set_updated_at();

-- ───────────────────────── leads ─────────────────────────
create sequence public.lead_code_seq start 1;

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  lead_code text not null unique default ('SRU27-' || lpad(nextval('public.lead_code_seq')::text, 6, '0')),
  full_name text not null,
  mobile text,                         -- normalised E.164, e.g. +919876543210
  alternate_mobile text,
  email text,
  state text,
  district text,
  qualification text,
  stream text,
  programme text,
  admission_year integer not null default 2027,
  preferred_language text,
  acquisition_source public.lead_source not null,   -- ORIGINAL source; never overwritten
  acquisition_platform text,                         -- facebook | instagram | null
  latest_channel public.lead_source not null,        -- most recent enquiry channel
  campaign_id uuid references public.campaigns(id) on delete set null,
  campaign_name text,
  ad_name text,
  assigned_to uuid references public.user_profiles(id) on delete set null,
  assigned_at timestamptz,
  assigned_by uuid references public.user_profiles(id) on delete set null,
  stage public.lead_stage not null default 'NEW_LEAD',
  latest_call_outcome public.call_outcome,
  priority public.lead_priority not null default 'MEDIUM',
  notes text,                                        -- latest note summary (full notes in lead_notes)
  last_contacted_at timestamptz,
  next_follow_up_at timestamptz,
  contact_attempts integer not null default 0,
  application_status text not null default 'NOT_STARTED' check (application_status in ('NOT_STARTED','STARTED','SUBMITTED')),
  admission_status text not null default 'NOT_STARTED' check (admission_status in ('NOT_STARTED','PROCESSING','PENDING_VERIFICATION','CONFIRMED')),
  closure_reason text,
  consent_given boolean not null default false,
  consent_at timestamptz,
  is_minor boolean,
  -- monotonic "reached" timestamps feed the funnel & KPIs
  first_contacted_at timestamptz,
  first_interested_at timestamptz,
  first_qualified_at timestamptz,
  application_submitted_at timestamptz,
  admission_confirmed_at timestamptz,
  closed_at timestamptz,
  total_enquiries integer not null default 1,
  needs_review boolean not null default false,
  is_synthetic boolean not null default false,      -- demonstration data flag (seed only)
  version integer not null default 1,               -- optimistic concurrency
  deleted_at timestamptz,                           -- soft delete (data-erasure workflow)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint leads_identifier_chk check (mobile is not null or email is not null or full_name <> '')
);
create trigger trg_leads_updated before update on public.leads for each row execute function public.set_updated_at();
create index leads_assigned_idx on public.leads (assigned_to, stage) where deleted_at is null;
create index leads_stage_idx on public.leads (stage) where deleted_at is null;
create index leads_created_idx on public.leads (created_at desc) where deleted_at is null;
create index leads_mobile_idx on public.leads (mobile) where deleted_at is null;
create index leads_email_idx on public.leads (lower(email)) where deleted_at is null;
create index leads_source_idx on public.leads (acquisition_source);
create index leads_programme_idx on public.leads (programme);
create index leads_state_idx on public.leads (state, district);
create index leads_next_fu_idx on public.leads (next_follow_up_at) where deleted_at is null;
create index leads_unassigned_idx on public.leads (created_at desc) where assigned_to is null and deleted_at is null;
create index leads_name_trgm on public.leads using gin (full_name extensions.gin_trgm_ops);
create index leads_code_trgm on public.leads using gin (lead_code extensions.gin_trgm_ops);

-- ───────────────────────── lead_enquiries (touchpoints) ─────────────────────────
create table public.lead_enquiries (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  channel public.lead_source not null,                -- how this enquiry arrived
  acquisition_source public.lead_source not null,     -- attributed source (Meta Ads can drive a Website enquiry)
  platform text,
  enquiry_type text,
  external_id text,                                   -- meta lead id / website submission id / wa message id
  campaign_id uuid references public.campaigns(id) on delete set null,
  campaign_name text,
  adset_id text, adset_name text, ad_id text, ad_name text,
  form_id text, page_id text,
  utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  referrer text,
  page_url text,
  programme_interest text,
  was_duplicate boolean not null default false,       -- matched an existing lead
  match_reason text,
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index lead_enquiries_external_uq on public.lead_enquiries (channel, external_id) where external_id is not null;
create index lead_enquiries_lead_idx on public.lead_enquiries (lead_id, received_at desc);
create index lead_enquiries_src_idx on public.lead_enquiries (acquisition_source, received_at);
create index lead_enquiries_campaign_idx on public.lead_enquiries (campaign_name);

-- ───────────────────────── assignments ─────────────────────────
create table public.lead_assignments (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  assigned_to uuid references public.user_profiles(id) on delete set null,
  assigned_by uuid references public.user_profiles(id) on delete set null,   -- null = automatic rule
  method text not null default 'MANUAL' check (method in ('MANUAL','BULK','ROUND_ROBIN','IMPORT','UNASSIGN')),
  reason text,
  assigned_at timestamptz not null default now(),
  unassigned_at timestamptz,
  first_contact_at timestamptz
);
create index lead_assignments_lead_idx on public.lead_assignments (lead_id, assigned_at desc);
create index lead_assignments_user_idx on public.lead_assignments (assigned_to, assigned_at desc);

-- ───────────────────────── status history ─────────────────────────
create table public.lead_status_history (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  previous_stage public.lead_stage,
  new_stage public.lead_stage not null,
  changed_by uuid references public.user_profiles(id) on delete set null,
  note text,
  reason text,
  follow_up_id uuid,
  created_at timestamptz not null default now()
);
create index lead_status_history_lead_idx on public.lead_status_history (lead_id, created_at desc);
create index lead_status_history_user_idx on public.lead_status_history (changed_by, new_stage, created_at);

-- ───────────────────────── notes ─────────────────────────
create table public.lead_notes (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  author_id uuid references public.user_profiles(id) on delete set null,
  body text not null check (length(body) between 1 and 5000),
  created_at timestamptz not null default now()
);
create index lead_notes_lead_idx on public.lead_notes (lead_id, created_at desc);

-- ───────────────────────── activities (timeline) ─────────────────────────
create table public.lead_activities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  actor_id uuid references public.user_profiles(id) on delete set null,
  kind text not null,       -- LEAD_RECEIVED, ASSIGNED, REASSIGNED, STATUS_CHANGED, CALL_LOGGED, NOTE_ADDED, FOLLOW_UP_SCHEDULED, ...
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index lead_activities_lead_idx on public.lead_activities (lead_id, created_at desc);
create index lead_activities_recent_idx on public.lead_activities (created_at desc);

-- ───────────────────────── call logs ─────────────────────────
create table public.call_logs (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  counsellor_id uuid references public.user_profiles(id) on delete set null,
  outcome public.call_outcome not null,
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  notes text,
  source text not null default 'MANUAL' check (source in ('MANUAL','AI_CALLING','TELEPHONY')),
  external_call_id text,
  called_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index call_logs_lead_idx on public.call_logs (lead_id, called_at desc);
create index call_logs_user_idx on public.call_logs (counsellor_id, called_at desc);
create unique index call_logs_external_uq on public.call_logs (source, external_call_id) where external_call_id is not null;

-- ───────────────────────── follow-ups ─────────────────────────
create table public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  counsellor_id uuid references public.user_profiles(id) on delete set null,
  type public.follow_up_type not null default 'PHONE_CALL',
  scheduled_at timestamptz not null,
  priority public.lead_priority not null default 'MEDIUM',
  notes text,
  status public.follow_up_status not null default 'PENDING',
  completed_at timestamptz,
  completed_by uuid references public.user_profiles(id) on delete set null,
  reschedule_count integer not null default 0,
  last_reschedule_reason text,
  created_by uuid references public.user_profiles(id) on delete set null,
  reminder_sent_at timestamptz,
  overdue_notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_follow_ups_updated before update on public.follow_ups for each row execute function public.set_updated_at();
create index follow_ups_user_idx on public.follow_ups (counsellor_id, status, scheduled_at);
create index follow_ups_due_idx on public.follow_ups (scheduled_at) where status = 'PENDING';
create index follow_ups_lead_idx on public.follow_ups (lead_id, scheduled_at desc);

-- ───────────────────────── WhatsApp ─────────────────────────
create table public.whatsapp_conversations (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references public.leads(id) on delete set null,
  wa_id text not null unique,                 -- sender phone as delivered by WhatsApp (digits)
  profile_name text,
  last_message_at timestamptz,
  last_message_preview text,
  last_inbound_at timestamptz,                -- drives the 24-hour customer-service window
  unread_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_wa_conv_updated before update on public.whatsapp_conversations for each row execute function public.set_updated_at();
create index wa_conv_lead_idx on public.whatsapp_conversations (lead_id);
create index wa_conv_recent_idx on public.whatsapp_conversations (last_message_at desc);

create table public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.whatsapp_conversations(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  direction text not null check (direction in ('INBOUND','OUTBOUND')),
  wa_message_id text,
  message_type text not null default 'text',
  body text,
  template_name text,
  status text not null default 'RECEIVED' check (status in ('RECEIVED','QUEUED','SENT','DELIVERED','READ','FAILED')),
  error text,
  sent_by uuid references public.user_profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index wa_msg_external_uq on public.whatsapp_messages (wa_message_id) where wa_message_id is not null;
create index wa_msg_conv_idx on public.whatsapp_messages (conversation_id, created_at);
create index wa_msg_lead_idx on public.whatsapp_messages (lead_id, created_at);

-- ───────────────────────── applications / admissions ─────────────────────────
create table public.applications (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null unique references public.leads(id) on delete cascade,
  started_at timestamptz,
  submitted_at timestamptz,
  reference_number text,
  programme text,
  document_status public.verification_status not null default 'NOT_STARTED',
  eligibility_status public.verification_status not null default 'NOT_STARTED',
  fee_status public.verification_status not null default 'NOT_STARTED',
  updated_by uuid references public.user_profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_applications_updated before update on public.applications for each row execute function public.set_updated_at();
create unique index applications_ref_uq on public.applications (reference_number) where reference_number is not null;

create table public.admissions (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null unique references public.leads(id) on delete cascade,
  status text not null default 'PENDING' check (status in ('PENDING','VERIFIED','REVOKED')),
  credited_counsellor_id uuid references public.user_profiles(id) on delete set null,  -- owner at verification time
  verified_by uuid references public.user_profiles(id) on delete set null,
  verified_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_admissions_updated before update on public.admissions for each row execute function public.set_updated_at();

-- ───────────────────────── advertising metrics ─────────────────────────
create table public.advertising_metrics (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references public.campaigns(id) on delete cascade,
  external_campaign_id text,
  campaign_name text,
  metric_date date not null,
  spend numeric(14,2) not null check (spend >= 0),
  currency text not null default 'INR',
  impressions bigint,
  clicks bigint,
  verified boolean not null default false,   -- true only when fetched from the Marketing API or confirmed by an admin
  origin text not null default 'META_MARKETING_API' check (origin in ('META_MARKETING_API','MANUAL')),
  created_at timestamptz not null default now(),
  unique (external_campaign_id, metric_date)
);

-- ───────────────────────── notifications ─────────────────────────
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.user_profiles(id) on delete cascade,
  kind text not null,
  title text not null,
  body text,
  lead_id uuid references public.leads(id) on delete cascade,
  link text,
  dedupe_key text,
  is_read boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, is_read, created_at desc);
create unique index notifications_dedupe_uq on public.notifications (user_id, dedupe_key) where dedupe_key is not null;

-- ───────────────────────── integrations / webhooks ─────────────────────────
create table public.integration_settings (
  provider text primary key check (provider in ('META_LEADS','META_MARKETING','WEBSITE','FORMSPREE','WHATSAPP','AI_CALLING')),
  status public.integration_status not null default 'NOT_CONFIGURED',
  config jsonb not null default '{}'::jsonb,        -- NON-secret config only (page ids, form ids, field mappings)
  last_success_at timestamptz,
  last_event_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  updated_by uuid references public.user_profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create trigger trg_integration_updated before update on public.integration_settings for each row execute function public.set_updated_at();
insert into public.integration_settings (provider) values ('META_LEADS'),('META_MARKETING'),('WEBSITE'),('FORMSPREE'),('WHATSAPP'),('AI_CALLING');

create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  external_event_id text not null,             -- idempotency key
  event_type text,
  payload jsonb not null,
  signature_valid boolean,
  status public.webhook_status not null default 'RECEIVED',
  attempts integer not null default 0,
  next_retry_at timestamptz,
  error text,
  lead_id uuid references public.leads(id) on delete set null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, external_event_id)
);
create index webhook_events_retry_idx on public.webhook_events (next_retry_at) where status = 'FAILED';
create index webhook_events_recent_idx on public.webhook_events (provider, received_at desc);

-- ───────────────────────── imports ─────────────────────────
create table public.import_jobs (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  source_label text,
  campaign_name text,
  status text not null default 'COMPLETED' check (status in ('PROCESSING','COMPLETED','FAILED')),
  total_rows integer not null default 0,
  created_count integer not null default 0,
  merged_count integer not null default 0,
  failed_count integer not null default 0,
  assigned_to uuid references public.user_profiles(id) on delete set null,
  failed_rows jsonb not null default '[]'::jsonb,
  consent_confirmed boolean not null default false,
  created_by uuid references public.user_profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ───────────────────────── consent ─────────────────────────
create table public.consent_records (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  channel public.lead_source not null,
  given boolean not null,
  consent_text text,
  consent_version text,
  recorded_at timestamptz not null default now()
);
create index consent_records_lead_idx on public.consent_records (lead_id);

-- ───────────────────────── duplicates awaiting review ─────────────────────────
create table public.duplicate_candidates (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  matched_lead_id uuid not null references public.leads(id) on delete cascade,
  reason text not null,
  score numeric(4,3),
  status text not null default 'OPEN' check (status in ('OPEN','MERGED','DISMISSED')),
  reviewed_by uuid references public.user_profiles(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  check (lead_id <> matched_lead_id)
);
create unique index duplicate_candidates_pair_uq on public.duplicate_candidates (least(lead_id, matched_lead_id), greatest(lead_id, matched_lead_id));
create index duplicate_candidates_open_idx on public.duplicate_candidates (status, created_at desc);

-- ───────────────────────── saved views & app settings ─────────────────────────
create table public.saved_views (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.user_profiles(id) on delete cascade,
  name text not null,
  filters jsonb not null default '{}'::jsonb,
  is_shared boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references public.user_profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.app_settings (key, value) values
  ('auto_assignment', '{"enabled": false, "last_index": -1}'::jsonb),
  ('retention', '{"months": 36}'::jsonb),
  ('admission_year', '{"current": 2027}'::jsonb);

-- ───────────────────────── audit log (append-only) ─────────────────────────
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.user_profiles(id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_recent_idx on public.audit_logs (created_at desc);
create index audit_logs_entity_idx on public.audit_logs (entity, entity_id);

-- Append-only guard for history tables: nobody (including admins) edits or deletes history rows.
create or replace function public.block_mutation() returns trigger language plpgsql as $$
begin
  -- Maintenance RPCs (crm_erase_lead, crm_resolve_duplicate) set app.maintenance = 'on' inside their own transaction.
  if coalesce(current_setting('app.maintenance', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;
  raise exception '% is append-only', tg_table_name using errcode = '42501';
end $$;

create trigger trg_audit_immutable before update or delete on public.audit_logs for each row execute function public.block_mutation();
create trigger trg_status_history_immutable before update or delete on public.lead_status_history for each row execute function public.block_mutation();
create trigger trg_activities_immutable before update or delete on public.lead_activities for each row execute function public.block_mutation();
create trigger trg_notes_immutable before update or delete on public.lead_notes for each row execute function public.block_mutation();
