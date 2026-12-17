# SRU website → CRM lead capture

## Architecture (CRM is the only destination)
```
student browser ──▶ sruraipur.vercel.app  /api/leads  (website SERVER)
                         ├─▶ CRM  POST /api/leads/website   (Bearer token, Idempotency-Key = submission id)   ← sole destination
                         └─▶ if the CRM cannot take it: CRM database outbox (crm_website_outbox_enqueue, migration 0022)
```
* Formspree is permanently discontinued. No browser-direct submission, no mirror, no third-party form service. The CRM token lives only on the website's server (`CRM_LEAD_TOKEN`); the website never writes to CRM tables.
* Every form (main, popup, counselling, brochure, scholarship, programme "Enquire Now") posts to the website's own `/api/leads`, which forwards to the CRM with the same `submission_id`, consent text/version, programme, UTMs and timestamps.
* The CRM stores the raw event first (`webhook_events`, unique on provider + id) and the lead is unique on (`WEBSITE`, `submission_id`), so retries and double delivery never create a second lead or enquiry.
* **Outcomes:** CRM accepts → success. CRM fails but the outbox queues it → success, automatic retry (Supabase Cron `/api/cron/webhook-retries`, atomic claim, back-off capped at 6 h, 48 attempts ≈ 10 days). Both fail → no success is shown, the form data stays in the browser and a friendly error asks the student to retry. A 4xx validation rejection is not queued.
* Admins see website connection, last received, processed, pending recovery, failed, last successful retry and duplicates prevented on **Integrations → SRU admissions website**, with a *Retry now* button (migration 0024).

## What the CRM does with a website enquiry (existing ingestion core, unchanged matching rules)
New lead → `NEW_LEAD`, acquisition source Website (or Meta only for paid Meta UTM clicks), `source_detail = SRU Admissions Website` (migration 0021), campaign = `utm_campaign`,
UTMs/landing URL on the enquiry, consent recorded exactly as submitted (never inferred), admin notification, auto-assignment only when enabled (capacity-free round robin).
Same student again (mobile / email with a similar name) → one lead, a new repeat enquiry, original source/owner/status untouched. A different name on the same mobile → separate lead flagged for review.

## Outbox set-up (CRM side, once)
1. Apply `0022_website_outbox_recovery.sql`, then in Supabase SQL Editor create the shared secret (generate 32+ random characters; do not reuse another secret):
   `select vault.create_secret('<random 32+ char value>', 'website_outbox_secret');` — then run `docs/sql/verify_0022.sql` (all four rows must be true).
2. Website project env (names only): `CRM_OUTBOX_URL` (the Supabase project URL), `CRM_OUTBOX_ANON_KEY` (the public anon key), `CRM_OUTBOX_SECRET` (same value as the vault secret). Redeploy the website.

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
3. Submit again with the same details after 24 h → one lead, a second enquiry (repeat).
4. Delete the test lead from the CRM (Lead deletion) afterwards.


## Duplicate handling (migration 0023) and CRM-only delivery (migration 0024)

* Historical Formspree delivery rows (`lead_delivery_status`) are kept untouched; migration 0024 only retires the mirror functions. The legacy `/api/webhooks/formspree`, resend and delivery-status endpoints are removed.
* Duplicate handling lives in `_ingest_core` for every source; review decisions (merge / keep separate / link as repeat / review later) are audited in `duplicate_review_events`. Applications and confirmed admissions are never moved or deleted by a merge; two students who both hold in-progress application or admission records cannot be merged.
