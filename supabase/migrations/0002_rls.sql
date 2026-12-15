-- Row-level security. The browser (anon/authenticated roles) can only READ, and only what its role allows.
-- Every write goes through SECURITY DEFINER functions (0003) that re-check role and ownership, or through the
-- server-only service role. Direct INSERT/UPDATE/DELETE from clients is denied because no such policy exists.

-- ───────────────────────── helper predicates ─────────────────────────
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select role = 'ADMIN' and is_active from public.user_profiles where id = auth.uid()), false)
$$;

create or replace function public.is_active_user() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_active from public.user_profiles where id = auth.uid()), false)
$$;

create or replace function public.can_access_lead(p_lead uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from public.leads l
    where l.id = p_lead and l.assigned_to = auth.uid() and l.deleted_at is null and public.is_active_user()
  )
$$;

-- Names only (no email/phone) so timelines can show who did what.
create or replace view public.user_directory as
  select id, full_name, role, is_active from public.user_profiles;
grant select on public.user_directory to authenticated;

-- ───────────────────────── enable RLS everywhere ─────────────────────────
alter table public.user_profiles enable row level security;
alter table public.campaigns enable row level security;
alter table public.leads enable row level security;
alter table public.lead_enquiries enable row level security;
alter table public.lead_assignments enable row level security;
alter table public.lead_status_history enable row level security;
alter table public.lead_notes enable row level security;
alter table public.lead_activities enable row level security;
alter table public.call_logs enable row level security;
alter table public.follow_ups enable row level security;
alter table public.whatsapp_conversations enable row level security;
alter table public.whatsapp_messages enable row level security;
alter table public.applications enable row level security;
alter table public.admissions enable row level security;
alter table public.advertising_metrics enable row level security;
alter table public.notifications enable row level security;
alter table public.integration_settings enable row level security;
alter table public.webhook_events enable row level security;
alter table public.import_jobs enable row level security;
alter table public.consent_records enable row level security;
alter table public.duplicate_candidates enable row level security;
alter table public.saved_views enable row level security;
alter table public.app_settings enable row level security;
alter table public.audit_logs enable row level security;

-- ───────────────────────── policies (SELECT only) ─────────────────────────
create policy profiles_read on public.user_profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());

create policy campaigns_read on public.campaigns for select to authenticated using (public.is_active_user());

create policy leads_read on public.leads for select to authenticated
  using (deleted_at is null and (public.is_admin() or (assigned_to = auth.uid() and public.is_active_user())));

-- Child tables of a lead: visible exactly when the parent lead is visible.
create policy enquiries_read on public.lead_enquiries for select to authenticated using (public.can_access_lead(lead_id));
create policy assignments_read on public.lead_assignments for select to authenticated using (public.can_access_lead(lead_id));
create policy status_history_read on public.lead_status_history for select to authenticated using (public.can_access_lead(lead_id));
create policy notes_read on public.lead_notes for select to authenticated using (public.can_access_lead(lead_id));
create policy activities_read on public.lead_activities for select to authenticated using (public.can_access_lead(lead_id));
create policy calls_read on public.call_logs for select to authenticated using (public.can_access_lead(lead_id));
create policy follow_ups_read on public.follow_ups for select to authenticated using (public.can_access_lead(lead_id));
create policy applications_read on public.applications for select to authenticated using (public.can_access_lead(lead_id));
create policy admissions_read on public.admissions for select to authenticated using (public.can_access_lead(lead_id));
create policy consent_read on public.consent_records for select to authenticated using (public.can_access_lead(lead_id));
create policy wa_conv_read on public.whatsapp_conversations for select to authenticated
  using (lead_id is not null and public.can_access_lead(lead_id) or public.is_admin());
create policy wa_msg_read on public.whatsapp_messages for select to authenticated
  using (lead_id is not null and public.can_access_lead(lead_id) or public.is_admin());

create policy notifications_read on public.notifications for select to authenticated using (user_id = auth.uid());

-- Admin-only tables (counsellors cannot see integration state, raw webhook payloads, imports, spend or audit trails).
create policy integration_admin_read on public.integration_settings for select to authenticated using (public.is_admin());
create policy webhook_admin_read on public.webhook_events for select to authenticated using (public.is_admin());
create policy import_admin_read on public.import_jobs for select to authenticated using (public.is_admin());
create policy adspend_admin_read on public.advertising_metrics for select to authenticated using (public.is_admin());
create policy duplicates_admin_read on public.duplicate_candidates for select to authenticated using (public.is_admin());
create policy audit_admin_read on public.audit_logs for select to authenticated using (public.is_admin());
create policy settings_read on public.app_settings for select to authenticated using (public.is_active_user());

-- Saved views: shared views are readable by all active users; only admins write them (via RPC / API).
create policy views_read on public.saved_views for select to authenticated
  using (public.is_active_user() and (is_shared or owner_id = auth.uid()));

-- Strip default table privileges: clients get SELECT only (RLS still applies); no anon access at all.
revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;
alter default privileges in schema public revoke all on tables from anon;

-- ───────────────────────── realtime ─────────────────────────
-- Realtime respects the SELECT policies above, so each subscriber only receives rows they may read.
do $$
declare t text;
begin
  foreach t in array array['leads','follow_ups','notifications','whatsapp_messages','whatsapp_conversations',
                           'lead_activities','lead_status_history','call_logs','lead_assignments','admissions','applications','duplicate_candidates']
  loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;
-- Full row images so UPDATE events carry old values (e.g. the previous assignee) for reconciliation.
alter table public.leads replica identity full;
alter table public.follow_ups replica identity full;
