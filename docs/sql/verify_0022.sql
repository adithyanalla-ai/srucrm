-- verify_0022: catalog-only checks (safe in the Supabase SQL Editor; reads no student data and prints no secret).
select 'crm_website_outbox_enqueue exists and is security definer' as check,
       coalesce((select prosecdef from pg_proc where oid = to_regprocedure('public.crm_website_outbox_enqueue(text,text,text,jsonb)')), false) as ok;
select 'anon may call it; authenticated and service_role may not' as check,
       has_function_privilege('anon', 'public.crm_website_outbox_enqueue(text,text,text,jsonb)', 'execute')
       and not has_function_privilege('authenticated', 'public.crm_website_outbox_enqueue(text,text,text,jsonb)', 'execute')
       and not has_function_privilege('service_role', 'public.crm_website_outbox_enqueue(text,text,text,jsonb)', 'execute') as ok;
select 'vault secret website_outbox_secret is set (24+ characters)' as check,
       exists (select 1 from vault.decrypted_secrets where name = 'website_outbox_secret' and length(decrypted_secret) >= 24) as ok;
select 'retry job claim function present' as check, to_regprocedure('public.crm_claim_failed_webhooks(integer,integer)') is not null as ok;
