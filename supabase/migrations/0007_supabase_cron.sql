-- Recurring jobs run on Supabase (pg_cron + pg_net), not Vercel Cron (Hobby plan allows daily schedules only).
-- Idempotent: safe to run repeatedly. Never touches existing tables/data. Contains NO secrets (see README -> "Supabase Cron").
--
-- Jobs (only functionality that actually exists is scheduled):
--   sru-crm-upcoming-reminders  */5  * * * *  in-DB   crm_cron_run('upcoming')   30-minute follow-up reminders
--   sru-crm-overdue-followups   */15 * * * *  in-DB   crm_cron_run('overdue')    overdue follow-up notifications
--   sru-crm-webhook-retries     */5  * * * *  HTTP    POST {app}/api/cron/webhook-retries (Bearer CRON_SECRET from Vault)
-- Not scheduled (not implemented in this codebase): marketing analytics sync (0 */6 * * *), daily reports (0 0 * * *).

-- Supabase ships both extensions; the guard only keeps the migration applicable on plain Postgres (tests, local).
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then create extension if not exists pg_cron; end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net')  then create extension if not exists pg_net with schema extensions; end if;
end $$;

-- execution log (service role only; RLS on, no policies)
create table if not exists public.cron_job_runs (
  id bigserial primary key,
  job text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'RUNNING' check (status in ('RUNNING','OK','FAILED','SKIPPED','ENQUEUED')),
  result jsonb,
  error text
);
create index if not exists cron_job_runs_job_idx on public.cron_job_runs (job, started_at desc);
alter table public.cron_job_runs enable row level security;
revoke all on public.cron_job_runs from anon, authenticated;
revoke all on sequence public.cron_job_runs_id_seq from anon, authenticated;

-- reminders split into modes (default 'all' keeps the old behaviour)
drop function if exists public.crm_run_reminders();
create or replace function public.crm_run_reminders(p_mode text default 'all') returns jsonb
language plpgsql security definer set search_path = public as $$
declare f record; upcoming int := 0; overdue int := 0;
begin
  if p_mode in ('all','upcoming') then
    for f in
      select fu.id, fu.lead_id, fu.counsellor_id, fu.scheduled_at, fu.type, l.full_name, l.lead_code
        from public.follow_ups fu join public.leads l on l.id = fu.lead_id
       where fu.status = 'PENDING' and fu.reminder_sent_at is null and fu.scheduled_at >= now() and fu.scheduled_at <= now() + interval '30 minutes'
         and l.deleted_at is null
       for update of fu skip locked
    loop
      perform public._notify(f.counsellor_id, 'FOLLOW_UP_UPCOMING', 'Follow-up due soon',
        f.full_name || ' — ' || to_char(f.scheduled_at at time zone 'Asia/Kolkata', 'HH12:MI AM'), f.lead_id, '/counsellor/leads/' || f.lead_id, 'fu-soon:' || f.id);
      update public.follow_ups set reminder_sent_at = now() where id = f.id;
      upcoming := upcoming + 1;
    end loop;
  end if;
  if p_mode in ('all','overdue') then
    for f in
      select fu.id, fu.lead_id, fu.counsellor_id, fu.scheduled_at, l.full_name
        from public.follow_ups fu join public.leads l on l.id = fu.lead_id
       where fu.status = 'PENDING' and fu.overdue_notified_at is null and fu.scheduled_at < now() - interval '5 minutes' and l.deleted_at is null
       for update of fu skip locked
    loop
      perform public._notify(f.counsellor_id, 'FOLLOW_UP_OVERDUE', 'Follow-up overdue',
        f.full_name || ' was due ' || to_char(f.scheduled_at at time zone 'Asia/Kolkata', 'DD Mon, HH12:MI AM'), f.lead_id, '/counsellor/leads/' || f.lead_id, 'fu-overdue:' || f.id);
      perform public._notify_admins('FOLLOW_UP_OVERDUE', 'Follow-up overdue', f.full_name || ' was due ' || to_char(f.scheduled_at at time zone 'Asia/Kolkata', 'DD Mon, HH12:MI AM'),
        f.lead_id, '/admin/follow-ups', 'fu-overdue:' || f.id);
      update public.follow_ups set overdue_notified_at = now() where id = f.id;   -- never auto-completes
      overdue := overdue + 1;
    end loop;
  end if;
  return jsonb_build_object('upcoming_notified', upcoming, 'overdue_notified', overdue);
end $$;

-- locked + logged runner for in-database jobs
create or replace function public.crm_cron_run(p_mode text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_job text := 'reminders:' || p_mode; v_id bigint; v_res jsonb;
begin
  if p_mode not in ('upcoming','overdue') then raise exception 'unknown mode %', p_mode; end if;
  if not pg_try_advisory_xact_lock(hashtext('sru-cron:' || v_job)) then
    insert into public.cron_job_runs(job, status, finished_at, result) values (v_job, 'SKIPPED', now(), '{"reason":"locked"}');
    return jsonb_build_object('skipped', true);
  end if;
  if p_mode = 'upcoming' then delete from public.cron_job_runs where started_at < now() - interval '30 days'; end if;
  insert into public.cron_job_runs(job) values (v_job) returning id into v_id;
  begin
    v_res := public.crm_run_reminders(p_mode);
    update public.cron_job_runs set status = 'OK', finished_at = now(), result = v_res where id = v_id;
  exception when others then
    update public.cron_job_runs set status = 'FAILED', finished_at = now(), error = left(sqlerrm, 1000) where id = v_id;
    v_res := jsonb_build_object('error', sqlerrm);
  end;
  return v_res;
end $$;

-- HTTP job: Vault-backed secure call to a CRM API endpoint.
-- Vault secrets (created manually, never in git): crm_app_url (https://your-app.vercel.app), crm_cron_secret (= CRON_SECRET).
create or replace function public.crm_cron_call(p_job text, p_path text) returns bigint
language plpgsql security definer set search_path = public, extensions, net as $$
declare v_url text; v_secret text; v_req bigint;
begin
  if p_path !~ '^/api/cron/[a-z-]+$' then raise exception 'invalid cron path'; end if;
  if not pg_try_advisory_xact_lock(hashtext('sru-cron:' || p_job)) then
    insert into public.cron_job_runs(job, status, finished_at, result) values (p_job, 'SKIPPED', now(), '{"reason":"locked"}');
    return null;
  end if;
  select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'crm_app_url'    limit 1;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'crm_cron_secret' limit 1;
  if v_url is null or v_secret is null then
    insert into public.cron_job_runs(job, status, finished_at, error) values (p_job, 'FAILED', now(), 'Vault secrets crm_app_url / crm_cron_secret are not set');
    return null;
  end if;
  select net.http_post(url := rtrim(v_url, '/') || p_path,
                       headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || v_secret),
                       body := '{}'::jsonb, timeout_milliseconds := 55000) into v_req;
  insert into public.cron_job_runs(job, status, finished_at, result) values (p_job, 'ENQUEUED', now(), jsonb_build_object('net_request_id', v_req));
  return v_req;
end $$;

-- lock down: service_role only (pg_cron runs as postgres, which owns the functions)
revoke execute on function public.crm_run_reminders(text)   from public, anon, authenticated;
revoke execute on function public.crm_cron_run(text)        from public, anon, authenticated;
revoke execute on function public.crm_cron_call(text, text) from public, anon, authenticated;
grant execute on function public.crm_run_reminders(text), public.crm_cron_run(text), public.crm_cron_call(text, text) to service_role;

-- idempotent scheduling (unschedule by name, then schedule): re-running never duplicates jobs
do $$
declare j text;
begin
  if to_regnamespace('cron') is null then
    raise warning 'pg_cron is not enabled: enable it in Dashboard -> Database -> Extensions, then re-run this migration';
    return;
  end if;
  for j in select jobname from cron.job where jobname in ('sru-crm-reminders','sru-crm-upcoming-reminders','sru-crm-overdue-followups','sru-crm-webhook-retries') loop
    perform cron.unschedule(j);
  end loop;
  perform cron.schedule('sru-crm-upcoming-reminders', '*/5 * * * *',  $c$select public.crm_cron_run('upcoming')$c$);
  perform cron.schedule('sru-crm-overdue-followups',  '*/15 * * * *', $c$select public.crm_cron_run('overdue')$c$);
  perform cron.schedule('sru-crm-webhook-retries',    '*/5 * * * *',  $c$select public.crm_cron_call('webhook-retries', '/api/cron/webhook-retries')$c$);
end $$;
