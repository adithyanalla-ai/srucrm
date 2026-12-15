-- Time-based reminders run INSIDE the database so they never depend on an open browser tab or a serverless cold start.
-- Idempotent: reminder_sent_at / overdue_notified_at flags and notification dedupe keys make repeated runs harmless.

create or replace function public.crm_run_reminders() returns jsonb
language plpgsql security definer set search_path = public as $$
declare f record; upcoming int := 0; overdue int := 0; lc text;
begin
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
    update public.follow_ups set overdue_notified_at = now() where id = f.id;   -- never auto-completes: it stays PENDING and overdue
    overdue := overdue + 1;
  end loop;
  return jsonb_build_object('upcoming_notified', upcoming, 'overdue_notified', overdue);
end $$;

-- Use pg_cron where the project has it enabled (Supabase: Database → Extensions → pg_cron). Safe to skip otherwise;
-- /api/cron/reminders calls the same function and can be scheduled from Vercel Cron or any external scheduler.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.unschedule(jobid) from cron.job where jobname = 'sru-crm-reminders';
    perform cron.schedule('sru-crm-reminders', '*/5 * * * *', 'select public.crm_run_reminders()');
  end if;
exception when others then
  raise notice 'pg_cron not scheduled (%): call /api/cron/reminders from an external scheduler instead', sqlerrm;
end $$;

-- ───────────────────────── function privilege lockdown ─────────────────────────
-- Default Supabase privileges grant EXECUTE on new functions to anon and authenticated. Browsers get only the RPCs they need.
do $$
declare fn record;
begin
  for fn in select p.oid::regprocedure as sig, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.prokind = 'f' and p.proname not like 'pg\_%' and p.proname not like 'gin\_%' and p.proname not like 'gtrgm%'
  loop
    execute format('revoke execute on function %s from public, anon', fn.sig);
    if (fn.proname like '\_%' and fn.proname not in ('_ist_day_start')) or fn.proname in ('crm_run_reminders','crm_ingest_lead','crm_ingest_whatsapp','crm_record_whatsapp_outbound','crm_update_whatsapp_status','block_mutation','set_updated_at') then
      execute format('revoke execute on function %s from authenticated', fn.sig);
    end if;
    execute format('grant execute on function %s to service_role', fn.sig);
  end loop;
end $$;
