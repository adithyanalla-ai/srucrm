-- Cron hardening (additive; migration 0007 does NOT need to be re-run). Safe to run repeatedly. No tables or data are touched.
--
-- 1. crm_cron_call: read the Vault secrets deterministically (newest wins), strip stray whitespace/newlines and wrapping quotes,
--    require an https URL, and record non-secret diagnostics with every request so a 401 can be explained.
-- 2. crm_cron_diagnose(): service-role/owner-only report on the Vault secrets (lengths, whitespace/quote flags, 8-char SHA-256
--    fingerprint, never the value) plus the latest HTTP responses, to compare against the Vercel log of `cron_auth_failed`.
-- 3. crm_claim_failed_webhooks(): atomic claim (FOR UPDATE SKIP LOCKED + lease) used by /api/cron/webhook-retries, so overlapping
--    runs can never retry the same event twice.

create or replace function public._cron_clean(p text) returns text
language sql immutable set search_path = public as $$
  select regexp_replace(btrim(p, E' \t\r\n'), E'^(["''])(.*)\\1$', '\2')
$$;

create or replace function public.crm_cron_call(p_job text, p_path text) returns bigint
language plpgsql security definer set search_path = public, extensions, net as $$
declare v_raw_url text; v_raw_secret text; v_url text; v_secret text; v_req bigint; v_diag jsonb;
begin
  if p_path !~ '^/api/cron/[a-z-]+$' then raise exception 'invalid cron path'; end if;
  if not pg_try_advisory_xact_lock(hashtext('sru-cron:' || p_job)) then
    insert into public.cron_job_runs(job, status, finished_at, result) values (p_job, 'SKIPPED', now(), '{"reason":"locked"}');
    return null;
  end if;
  select decrypted_secret into v_raw_url    from vault.decrypted_secrets where name = 'crm_app_url'    order by updated_at desc nulls last, created_at desc nulls last limit 1;
  select decrypted_secret into v_raw_secret from vault.decrypted_secrets where name = 'crm_cron_secret' order by updated_at desc nulls last, created_at desc nulls last limit 1;
  v_url := rtrim(public._cron_clean(v_raw_url), '/'); v_secret := public._cron_clean(v_raw_secret);
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    insert into public.cron_job_runs(job, status, finished_at, error) values (p_job, 'FAILED', now(), 'Vault secrets crm_app_url / crm_cron_secret are not set');
    return null;
  end if;
  if v_url !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?$' then   -- origin only: redirects (which can drop the Authorization header) and odd paths are avoided
    insert into public.cron_job_runs(job, status, finished_at, error) values (p_job, 'FAILED', now(), 'crm_app_url must look like https://your-app.vercel.app (https, no path)');
    return null;
  end if;
  v_diag := jsonb_build_object(
    'url_host', substring(v_url from '^https://(.*)$'),
    'secret_len', length(v_secret),
    'secret_fp', left(encode(sha256(convert_to(v_secret, 'UTF8')), 'hex'), 8),
    'secret_was_trimmed', v_raw_secret is distinct from v_secret,
    'url_was_trimmed', v_raw_url is distinct from v_url);
  select net.http_post(url := v_url || p_path,
                       headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
                       body := '{}'::jsonb, timeout_milliseconds := 55000) into v_req;
  insert into public.cron_job_runs(job, status, finished_at, result) values (p_job, 'ENQUEUED', now(), v_diag || jsonb_build_object('net_request_id', v_req));
  return v_req;
end $$;

create or replace function public.crm_cron_diagnose() returns jsonb
language plpgsql security definer set search_path = public, extensions, net as $$
declare r jsonb := '{}'::jsonb; v_name text; v_n int; v_val text; v_clean text;
begin
  foreach v_name in array array['crm_app_url', 'crm_cron_secret'] loop
    select count(*) into v_n from vault.decrypted_secrets where name = v_name;
    select decrypted_secret into v_val from vault.decrypted_secrets where name = v_name order by updated_at desc nulls last, created_at desc nulls last limit 1;
    v_clean := public._cron_clean(v_val);
    r := r || jsonb_build_object(v_name, jsonb_build_object(
      'present', v_val is not null, 'copies', v_n, 'length', length(v_val), 'clean_length', length(v_clean),
      'has_outer_whitespace_or_quotes', v_val is distinct from v_clean,
      'fingerprint', case when v_name = 'crm_cron_secret' and v_clean is not null then left(encode(sha256(convert_to(v_clean, 'UTF8')), 'hex'), 8) end,
      'host', case when v_name = 'crm_app_url' then substring(rtrim(v_clean, '/') from '^https://([^/]*)') end,
      'url_ok', case when v_name = 'crm_app_url' then rtrim(v_clean, '/') ~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?$' end));
  end loop;
  r := r || jsonb_build_object('recent_responses', coalesce((
    select jsonb_agg(x order by x.id desc) from (
      select h.id, h.status_code, left(h.content, 160) as body, h.error_msg, h.created
        from net._http_response h order by h.id desc limit 5) x), '[]'::jsonb));
  return r;
end $$;

create or replace function public.crm_claim_failed_webhooks(p_limit integer default 50, p_lease_seconds integer default 600)
returns table (id uuid, provider text, payload jsonb, attempts integer)
language sql security definer set search_path = public as $$
  with due as (
    select w.id from public.webhook_events w
     where w.status = 'FAILED' and w.next_retry_at is not null and w.next_retry_at <= now()
     order by w.received_at limit greatest(1, least(p_limit, 200))
       for update skip locked)
  update public.webhook_events e set next_retry_at = now() + make_interval(secs => p_lease_seconds)
    from due where e.id = due.id
  returning e.id, e.provider::text, e.payload, e.attempts
$$;

revoke execute on function public._cron_clean(text), public.crm_cron_call(text, text), public.crm_cron_diagnose(),
  public.crm_claim_failed_webhooks(integer, integer) from public, anon, authenticated;
grant execute on function public.crm_cron_call(text, text), public.crm_cron_diagnose(), public.crm_claim_failed_webhooks(integer, integer) to service_role;
