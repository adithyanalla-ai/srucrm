# CRM — by Eject Solutions

Admissions CRM (provided by Eject Solutions) used by **Shri Rawatpura Sarkar University, Raipur — Admissions 2027**. It sits behind the public landing page (https://sruraipur.vercel.app) and gathers every enquiry — Meta Lead Ads, the website, WhatsApp Business, manual entry and CSV/Excel imports — into one Postgres database with two workspaces:
Branding lives in `src/lib/brand.ts` (product: CRM by Eject Solutions; university: configured separately and kept on application forms, PDFs and records).


* **Admin workspace** (`/admin`) — all leads, assignment, pipeline, team performance, analytics, integrations, import/export, audit logs, settings.
* **Counsellor workspace** (`/counsellor`) — only the leads assigned to that counsellor; mobile-first call workflow, follow-ups, calendar, inbox.

Stack: Next.js 15 (App Router) · React 19 · TypeScript · Tailwind · TanStack Query/Table · Recharts · React Hook Form + Zod · Supabase (Postgres, Auth, Realtime, RLS) · Vercel.

> **Status honesty.** This repository contains complete application code, migrations and tests. Nothing here has been deployed or connected to Meta, WhatsApp or a live Supabase project by the author of this code — see *What has and has not been verified* at the end.

## 1. How it works

| Concern | Design |
|---|---|
| Source of truth | Postgres only. The browser holds no authoritative state (no localStorage as DB). |
| Reads | Browser → Supabase with the user's session; **row-level security** limits counsellors to their own leads. |
| Writes | Browser → `/api/*` route → the user's own session → `SECURITY DEFINER` function that re-checks role, ownership, version and business rules. Clients have **SELECT-only** table grants. |
| Real-time | Postgres change events only *invalidate* queries; the UI re-reads from the DB. A reconnect triggers a full refresh, and a failed save always shows an error and re-reads real state. |
| Concurrency | `leads.version` optimistic locking → a stale update returns HTTP 409 and the UI refreshes. Assignments take ordered row locks (no deadlocks). |
| Ingestion | Raw webhook is stored first (`webhook_events`, unique per provider event id), then processed by one idempotent, de-duplicating SQL core. Failures retry with back-off via `/api/cron/webhook-retries` every 5 minutes (8 attempts; 48 / about 10 days for website enquiries). |
| Dedupe | One central ingestion core for every source (website, scholarship, Meta, WhatsApp, manual, import, application registration). Same submission id = technical redelivery, ignored and never counted. Same mobile/alternate mobile/email **and the same name** = a repeat enquiry on the same student (history kept; an identical website submission within 2 minutes is stored but not counted). Shared contact with a different or merely similar name = a separate student plus a *Duplicate Review* item (shared contact / high-confidence / ambiguous) — **never auto-merged**. Same name with different contact is never flagged. Matching never crosses the production/test boundary. The first acquisition source and every touchpoint are kept. |
| History | `audit_logs`, `lead_status_history`, `lead_activities`, `lead_notes` are append-only (DB trigger). |
| Time | Everything is shown and bucketed in **Asia/Kolkata**. |
| Reminders | `crm_run_reminders()` runs inside Postgres via pg_cron (upcoming every 5 min, overdue every 15 min). Notifications persist until read. |
| Secrets | Server environment variables only. The Integrations page shows *whether* each is set, never the value. |

Pipeline rules enforced in the database: unanswered/busy/switched-off calls never regress an Interested/Qualified lead; closing a lead requires a reason; *Callback requested* and *Counselling scheduled* require a follow-up time; **Admission Confirmed requires admin verification** (documents, eligibility and fee verified, or an audited override). Counsellors cannot export, cannot see integration settings, and cannot verify admissions.

## 2. Setup

### 2.1 Supabase
> Step-by-step beginner guide with env-variable table, Vault, cron checks and troubleshooting: **[docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md)**.
1. Create a Supabase project.
2. **Authentication → Providers → Email**: keep Email enabled, **turn off "Allow new users to sign up"** (public registration must stay disabled), and set *Site URL* and redirect URLs to your CRM domain (`/auth/callback`).
3. Apply the migrations **in order** (SQL editor, or `supabase db push`): `supabase/migrations/0001` … `0011` (`0008` fixes dashboard function permissions, `0009` hardens cron authentication, `0010` fixes counsellor provisioning, `0011` adds the bulk lead import, `0012` adds safe test-data management and capacity enforcement, `0013` repairs the scoped dashboard functions, `0014` adds dashboard import-batch management, `0019` adds online/offline admission applications with PDF generation and private document storage, `0020` fixes application creation and registers new students with their application). The first migration enables `pg_trgm` (name similarity). Migration `0007_supabase_cron.sql` schedules the recurring jobs (see **Supabase Cron** below).
4. Enable Realtime for the tables listed in `0002_rls.sql` (the migration adds them to the `supabase_realtime` publication).

### 2.2 Environment
Copy `.env.example` → `.env.local` (local) or add the variables in Vercel. Required: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server only), `CRON_SECRET`. The rest are per-integration and may stay blank — those integrations then show **Not Configured**.

### 2.3 First administrator
```bash
ADMIN_EMAIL=you@sru.edu.in ADMIN_NAME="Admissions Admin" ADMIN_PASSWORD='12+ chars with letters and numbers' npm run create-admin
```
Then sign in at `/login` and add counsellors on **Counsellors** (invitation email, or a temporary password).

### 2.4 Local development
```bash
npm install
npm run dev            # http://localhost:3000
npm run typecheck && npm run lint && npm test && npm run build
```
Optional demo data (never run against production — the script refuses `NODE_ENV/VERCEL_ENV/CRM_ENV=production` and refuses any database that already contains real leads):
```bash
SEED_PASSWORD='12+ chars' npm run seed -- --yes     # 150 synthetic leads + 3 synthetic counsellors
```
Seeded records are flagged `is_synthetic`, use `@example.invalid` emails and placeholder numbers that are not meant to be dialled.

### 2.5 Deploy to Vercel
Import the repository, set the environment variables, deploy. `vercel.json` contains no crons (Vercel Hobby allows daily crons only); recurring jobs run on Supabase Cron.

## 3. Connecting the landing page (CRM-only)
Formspree is discontinued; the CRM is the only destination. Set on the website project (server-side only):
```
CRM_LEAD_ENDPOINT=https://<your-crm-domain>/api/leads/website
CRM_LEAD_TOKEN=<same value as WEBSITE_INGEST_TOKEN here>
CRM_OUTBOX_URL / CRM_OUTBOX_ANON_KEY / CRM_OUTBOX_SECRET   # database outbox used when the CRM app is briefly unreachable (migration 0022)
```
A student sees success only if the CRM or the outbox stored the enquiry. Remove `NEXT_PUBLIC_FORMSPREE_ENDPOINT`, `NEXT_PUBLIC_LEAD_DELIVERY` (website) and `FORMSPREE_WEBHOOK_TOKEN`, `FORMSPREE_ENDPOINT`, `WEBSITE_ORIGIN` (CRM); they are ignored.

## 3a. Removing applications safely (migration 0025)
Every rule below is enforced in the database (`crm_application_delete`, `crm_application_cancel`); the API and UI only show its verdict.

| Application | Administrator | Counsellor |
|---|---|---|
| Draft or unused offline record, no payment, no admission | **Delete** (any counsellor's) | **Delete** only their own, on a lead currently assigned to them (not if it already has documents / a received form, or administrator-verified documents) |
| Submitted, form received, under review, approved, rejected | **Cancel** (status *Cancelled*, reason mandatory, 10+ characters; form, PDF snapshot, documents and history kept) | not allowed |
| Any payment / fee state recorded, pending, verified or rejected, or any admission record (processing, confirmed, issued) | protected — neither action | protected |

* The student lead is never deleted. Its stage is recalculated from its own history (the stage before the application began; closed or later stages are left alone); first-contacted / submitted / confirmed milestones are never erased.
* Deletions are written to the append-only administrator register `application_deletions` and to `audit_logs`; application numbers are never reused.
* Files of a deleted draft are queued in `storage_cleanup_queue` in the same transaction and removed straight afterwards; anything that fails is retried by the existing 5-minute Supabase Cron job (`/api/cron/webhook-retries`), so no file is orphaned.
* The Lead ID (`leads.lead_code`, e.g. `SRU27-000123`) is generated by the database and is now immutable; the application number (`SRU-APP-2027-…`) is a separate identifier.
* Verification: `docs/sql/verify_0025.sql` (read-only, one result table).

## 3b. Deleting a student together with the draft application created for it (migration 0026)
When a counsellor registers a **new student directly through an application** and then deletes the draft, the dialog offers **Delete application only** (the student stays in My Leads / New Leads) or **Delete application and student lead**. The second option exists only when the database can prove the student was created exclusively for that draft.

* **Provenance, not labels.** `crm_application_start_new` now writes a row in `lead_provenance` in the same transaction as the lead. Source, campaign and enquiry-type labels are never trusted (they can be typed or imported). Students registered before 0026 are backfilled **only** where the append-only audit row `APPLICATION_STUDENT_REGISTERED` proves it (`evidence = AUDIT_BACKFILL`); every other lead is not eligible.
* **Eligibility (all in SQL, `_application_lead_assess`).** Provenance; an unsubmitted draft or awaiting-form application; exactly one application and one enquiry (the registration); no calls, follow-ups, notes, WhatsApp, linked external messages, duplicate/merge links, stage progress, other activity, payments, fees or admission records. A submitted application is cancelled, never deleted with its student.
* **Administrator:** deletes both directly and atomically. The existing secure lead deletion (`crm_lead_delete_execute`) is reused, so scope isolation and its audit apply. **Counsellor:** may delete their own draft only; deleting the student needs administrator approval. They file a request (`lead_deletion_requests`), administrators are notified and approve or reject on the Applications page; approval re-checks every rule and rolls back completely if anything changed.
* A private record is kept in `application_deletions` (`lead_deleted = true`) and in `audit_logs`. Lead IDs and application numbers come from sequences and are never reused. Counts, dashboards and sidebar badges are derived from live rows, so they follow immediately (plus realtime invalidation).
* Verification: `docs/sql/verify_0026.sql` (read-only, one result table). Existing production students are never deleted by the migration.

## 3c. Social Inbox — Instagram DM + Facebook Messenger (migration 0027)

Official Meta Messenger / Instagram Messaging webhooks feed a **Social Inbox** (Communication → Social Inbox). An incoming message creates a *conversation*,
never a lead; staff convert a conversation (normal lead pipeline: duplicate detection, immutable Lead ID, assignment) or link an existing lead.
Nothing is sent automatically; CRM replies are off until `META_MESSAGING_SEND_ENABLED=true`. The Meta Lead Ads card stays but is inactive.
Setup, env vars, callback URL, permissions, App Review and the production checklist: [docs/META_MESSAGING_SETUP.md](docs/META_MESSAGING_SETUP.md).
Apply `supabase/migrations/0027_social_messaging_inbox.sql`, then run `docs/sql/verify_0027.sql` (20 rows, all `ok = true`) **before** deploying the build that contains it
(the sidebar badge and dashboard cards degrade gracefully if the migration is missing).

## 4. Meta Lead Ads
1. Create a Meta app (Business), add **Webhooks**, subscribe your Page to `leadgen`.
2. Callback URL `https://<crm>/api/webhooks/meta`, verify token = `META_VERIFY_TOKEN`.
3. Set `META_APP_SECRET` and a Page access token with `leads_retrieval`, `pages_manage_metadata`, `pages_show_list` as `META_PAGE_ACCESS_TOKEN`. Business verification/App Review may be required by Meta before production leads flow.
4. Use **Integrations → Test connection**. Historical leads can be pulled per form via `POST /api/integrations/meta/sync` (admin).
Spend metrics need `META_MARKETING_ACCESS_TOKEN` + `META_AD_ACCOUNT_ID`; without verified spend, cost columns read **Not Available** (never ₹0).

## 5. WhatsApp Business Cloud API
Official API only (no scraping). Webhook `https://<crm>/api/webhooks/whatsapp` with `WHATSAPP_VERIFY_TOKEN`; set `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`. Free-form replies are possible only inside WhatsApp's 24-hour window; outside it the inbox says so. Without credentials the inbox is empty and counsellors use "Open in WhatsApp".

## 6. Operations
* **Backups/recovery**: enable Supabase daily backups (and PITR on paid plans). Restore = restore the project, re-check env vars, run `GET /api/health`.
* **Retention**: Settings → Data retention (months). Nothing is deleted automatically; closed/inactive leads past the window are for admin review.
* **Corrections & deletion requests**: admins can edit any profile field; *Data erasure* on a lead anonymises personal data permanently (audit trail keeps only that it happened).
* **Exports**: admin-only, formula-injection-safe CSV, every export audited.
* **Rotating a secret**: change the env var, redeploy, run *Test connection*.

## 7. Tests
`npm test` runs: 30 real-Postgres tests (embedded Postgres with stubbed Supabase auth) covering ingestion, assignment, workflow rules, follow-ups, reassignment, duplicates, RLS/permission denial, admission verification, webhook replay, concurrency, rollback atomicity, import/erasure and the seed contract; plus unit tests for phone normalisation, UTM attribution, Meta field mapping, HMAC/bearer checks, schemas and IST ranges, and mocked-database HTTP tests for the website and Meta webhook routes.

## 8. What has and has not been verified
**Verified (automated, in this repo):** SQL migrations apply cleanly on a real PostgreSQL; business rules, RLS isolation, idempotency, concurrency and atomicity (tests above); TypeScript, ESLint and a production `next build` pass.

**Not verified — requires your accounts:** a live Supabase project (Auth emails, Realtime delivery, PostgREST grants as seen through the Supabase API), a Vercel deployment, real Meta/WhatsApp credentials and webhooks, a real landing-page submission, and browser rendering at phone/tablet/desktop widths. Treat these as acceptance steps for first deployment (§2–§5).


## Supabase Cron (recurring jobs)

| Job | Schedule | Runs |
|---|---|---|
| `sru-crm-upcoming-reminders` | `*/5 * * * *` | `crm_cron_run('upcoming')` in Postgres |
| `sru-crm-overdue-followups` | `*/15 * * * *` | `crm_cron_run('overdue')` in Postgres |
| `sru-crm-webhook-retries` | `*/5 * * * *` | pg_net POST → `/api/cron/webhook-retries` |

Marketing-analytics sync (`0 */6 * * *`) and daily reports (`0 0 * * *`) are **not scheduled**: no such functionality exists in the code yet. Add a job when it does.
Leads, WhatsApp, status changes and notifications stay event-driven (webhooks + Supabase Realtime); cron only handles time-based work.
Security: endpoints require `Authorization: Bearer $CRON_SECRET`; the secret and app URL live in Supabase Vault, never in git. Each run takes an advisory lock, is logged in `cron_job_runs`, reminders are de-duplicated by flags + notification keys, retried webhooks are claimed atomically and capped at 8 attempts (48 for website enquiries).

### Activation steps
1. Vercel → Project → Settings → Environment Variables: set `CRON_SECRET` (`openssl rand -hex 32`) and redeploy.
2. Supabase Dashboard → Database → Extensions: enable **pg_cron** and **pg_net** (Vault is on by default).
3. SQL Editor: run `supabase/migrations/0007_supabase_cron.sql` (re-runnable; it replaces the old `sru-crm-reminders` job).
4. SQL Editor: store the secrets (use your real values; do not commit them):
   ```sql
   select vault.create_secret('https://eject-sru.vercel.app', 'crm_app_url');
   select vault.create_secret('SAME_VALUE_AS_CRON_SECRET', 'crm_cron_secret');
   -- to rotate: select vault.update_secret(id, 'new', 'crm_cron_secret') from vault.secrets where name = 'crm_cron_secret';
   ```
5. Verify: `select jobname, schedule, active from cron.job where jobname like 'sru-crm-%';` (3 rows), then after a few minutes
   `select job, status, started_at, error from public.cron_job_runs order by id desc limit 20;` and
   `select id, status_code, error_msg from net._http_response order by created desc limit 5;` (expect 200).
