-- 0022: durable recovery for website enquiries when the CRM web app is unreachable.
-- Additive and idempotent: one new function; no table/column/policy changes; no existing record touched.
--
-- Problem: the website server delivers each enquiry to Formspree AND to POST /api/leads/website. If Formspree accepts but the CRM web app is down, the CRM never
-- hears about the enquiry. The website now falls back to this function, which lives in the CRM *database* (reachable independently of the Vercel app) and only
-- ENQUEUES: it writes one row to the existing durable event log (public.webhook_events) as a FAILED event that is due now. The existing retry job
-- (/api/cron/webhook-retries, Supabase Cron every 5 min, atomic claim, exponential back-off) then ingests it through crm_ingest_lead — the same path, the same
-- matching rules, the same idempotency on the submission id. A replay of an event that already exists is a no-op ('exists').
--
-- Security: callable by the anon role only because the website has no privileged credential. It is useless without the shared secret stored in Supabase Vault
-- (secret name: website_outbox_secret — created manually, never in git). Without that vault secret the function refuses everything. It cannot read data, cannot touch
-- leads, accepts only WEBSITE enquiry payloads of bounded size whose submission_id equals the event id, and returns nothing but 'queued' / 'exists'.
create or replace function public.crm_website_outbox_enqueue(p_secret text, p_event_id text, p_event_type text, p_payload jsonb)
returns text
language plpgsql security definer set search_path = public as $$
declare v_secret text; v_ins int;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'website_outbox_secret' order by updated_at desc nulls last, created_at desc nulls last limit 1;
  v_secret := public._cron_clean(v_secret);
  if coalesce(v_secret, '') = '' or length(v_secret) < 24 then raise exception 'website outbox is not configured' using errcode = 'P0001'; end if;
  if coalesce(p_secret, '') = '' or sha256(convert_to(p_secret, 'utf8')) <> sha256(convert_to(v_secret, 'utf8')) then raise exception 'not authorised' using errcode = '42501'; end if;
  if p_event_id is null or length(p_event_id) not between 8 and 100 then raise exception 'invalid event id' using errcode = 'P0001'; end if;
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or length(p_payload::text) > 30000 then raise exception 'invalid payload' using errcode = 'P0001'; end if;
  if coalesce(p_payload ->> 'submission_id', '') <> p_event_id then raise exception 'submission id mismatch' using errcode = 'P0001'; end if;
  if coalesce(p_event_type, '') not in ('admission_enquiry','course_enquiry','scholarship_enquiry','brochure_request','counselling_request','parent_enquiry') then raise exception 'invalid event type' using errcode = 'P0001'; end if;

  insert into public.webhook_events (provider, external_event_id, event_type, payload, signature_valid, status, attempts, error, next_retry_at)
  values ('WEBSITE', p_event_id, p_event_type, p_payload, true, 'FAILED', 0, 'Queued by the website outbox: the CRM web app was unreachable', now())
  on conflict (provider, external_event_id) do nothing;
  get diagnostics v_ins = row_count;
  return case when v_ins = 1 then 'queued' else 'exists' end;
end $$;

revoke all on function public.crm_website_outbox_enqueue(text, text, text, jsonb) from public, authenticated, service_role;
grant execute on function public.crm_website_outbox_enqueue(text, text, text, jsonb) to anon;

notify pgrst, 'reload schema';
