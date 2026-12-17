# SRU website → CRM lead capture

## Architecture (one canonical path)
```
student browser ──▶ sruraipur.vercel.app  /api/leads  (website SERVER)
                         ├─▶ CRM  POST /api/leads/website   (Bearer token, optional HMAC)  ← canonical ingestion
                         └─▶ Formspree https://formspree.io/f/xvkrrwbe                       ← mirror / email notifications (unchanged)
```
* The CRM token lives only on the website's server (`CRM_LEAD_TOKEN`); nothing secret reaches a browser, and the website never writes to CRM tables.
* Both stores get the same `submission_id`. The CRM stores the raw event first (`webhook_events`, unique on provider + id) and the lead is unique on
  (`WEBSITE`, `submission_id`), so retries, double delivery or a Formspree webhook copy can never create a second lead or enquiry.
* The student sees "received" only if at least one durable store (CRM or Formspree) accepted the enquiry. A partial failure is logged as `lead.partial_delivery`
  (submission id only) and recovered by the CRM retry job (`/api/cron/webhook-retries`, Supabase Cron) when the CRM had stored the event but failed to process it.
* Formspree's own webhook (`/api/webhooks/formspree`) is **optional** and not part of this path. It is duplicate-safe (same submission id) if you later enable it as a safety net.

## What the CRM does with a website enquiry (existing ingestion core, unchanged matching rules)
New lead → `NEW_LEAD`, acquisition source Website (or Meta only for paid Meta UTM clicks), `source_detail = SRU Admissions Website` (migration 0021), campaign = `utm_campaign`,
UTMs/landing URL on the enquiry, consent recorded exactly as submitted (never inferred), admin notification, auto-assignment only when enabled (capacity-free round robin).
Same student again (mobile / email with a similar name) → one lead, a new repeat enquiry, original source/owner/status untouched. A different name on the same mobile → separate lead flagged for review.

## Environment variables (names only)
CRM (Vercel project for https://eject-sru.vercel.app): `WEBSITE_INGEST_TOKEN`, optional `WEBSITE_WEBHOOK_SECRET`, `NEXT_PUBLIC_APP_URL=https://eject-sru.vercel.app`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET`, optional `WEBSITE_URL`.
Website: `NEXT_PUBLIC_LEAD_DELIVERY=server`, `CRM_LEAD_ENDPOINT=https://eject-sru.vercel.app/api/leads/website`, `CRM_LEAD_TOKEN` (= `WEBSITE_INGEST_TOKEN`), optional `LEAD_WEBHOOK_SECRET` (= `WEBSITE_WEBHOOK_SECRET`).

## New domain checklist
1. Vercel (CRM): `NEXT_PUBLIC_APP_URL=https://eject-sru.vercel.app`, redeploy.
2. Supabase → Authentication → URL Configuration: Site URL and Redirect URLs include `https://eject-sru.vercel.app/**` (password reset / invites).
3. Supabase Vault, verify (read-only; never prints a secret): `select name, left(decrypted_secret, 40) as value_prefix from vault.decrypted_secrets where name = 'crm_app_url';`
   It must be `https://eject-sru.vercel.app` (no trailing slash). Only if it is wrong: `select vault.update_secret((select id from vault.secrets where name='crm_app_url'), 'https://eject-sru.vercel.app');`
   Do not rotate `crm_cron_secret` / `CRON_SECRET`. Then check `select job, status, started_at from public.cron_job_runs order by started_at desc limit 5;` shows recent OK runs.
4. Integrations → SRU admissions website → **Test connection** (it calls the public URL and the database; a stale domain shows as Connection error).

## Live verification (after both projects are deployed)
1. Submit the website form with a clearly fake student (name "ZZ Test Student", a number you own, consent ticked).
2. Within seconds: Admin dashboard counters rise (realtime), All Leads shows the lead as **Website / New Lead**, Integrations shows **Receiving leads** with a new "last processed" time.
3. Formspree dashboard shows the same submission. Submit again with the same details after 24 h → one lead, a second enquiry (repeat).
4. Delete the test lead from the CRM (Lead deletion) afterwards.
