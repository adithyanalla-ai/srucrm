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
* **Outbox (migration 0022):** if the CRM web app cannot take an enquiry (network error, 5xx, 401/403/408/429), the website server enqueues the unchanged payload (same
  `submission_id`, consent text and version) into the CRM *database* via `crm_website_outbox_enqueue` (anon role + a Vault secret; it can only add one event and returns
  `queued`/`exists`). The existing retry job (every 5 min, atomic claim, back-off capped at 6 h, 48 attempts ≈ 10 days for website events) then ingests it through
  `crm_ingest_lead`. A 4xx validation rejection is not queued (it would never succeed). If a later direct delivery of the same submission arrives, the CRM reports a duplicate.
* Residual risk: Formspree accepted **and** both the CRM web app **and** its database were unreachable. That is logged (`lead.partial_delivery`/`lead.outbox_failed`, no personal data);
  the record is still in Formspree and can be imported. The optional Formspree webhook (`/api/webhooks/formspree`, duplicate-safe) could backfill such gaps if your plan supports it — not relied on.
* The student sees "received" only if at least one durable store (CRM or Formspree) accepted the enquiry. A partial failure is logged as `lead.partial_delivery`
  (submission id only) and recovered by the CRM retry job (`/api/cron/webhook-retries`, Supabase Cron) when the CRM had stored the event but failed to process it.
* Formspree's own webhook (`/api/webhooks/formspree`) is **optional** and not part of this path. It is duplicate-safe (same submission id) if you later enable it as a safety net.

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
3. Formspree dashboard shows the same submission. Submit again with the same details after 24 h → one lead, a second enquiry (repeat).
4. Delete the test lead from the CRM (Lead deletion) afterwards.


## Formspree backup status and duplicate handling (migration 0023)

* The website reports the outcome of its independent Formspree copy to `POST /api/leads/website/delivery` (same bearer token). Stored per submission in `lead_delivery_status` as `DELIVERED`, `FAILED` or `AMBIGUOUS` with attempts, timestamps and a sanitised error class — never payloads or personal data. The Integrations page shows the totals and recent problems.
* `FAILED` copies are re-sent by the existing 5-minute retry job from the stored website payload (same submission id, exponential back-off, max 8 attempts). `AMBIGUOUS` copies (timeouts) are **never** re-sent automatically; an administrator can press *Resend* after checking Formspree's inbox and Spam folder.
* Optional CRM env vars: `FORMSPREE_ENDPOINT` (defaults to the SRU form) and `WEBSITE_ORIGIN` (defaults to `https://sruraipur.vercel.app`, sent as `Origin`/`Referer` on CRM-side resends).
* Duplicate handling lives in `_ingest_core` for every source; review decisions (merge / keep separate / link as repeat / review later) are audited in `duplicate_review_events`. Applications and confirmed admissions are never moved or deleted by a merge; two students who both hold in-progress application or admission records cannot be merged.
