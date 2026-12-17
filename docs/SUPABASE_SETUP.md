# SRU Admissions CRM — Supabase & deployment setup (no CLI needed)

Everything below is done in the **Supabase Dashboard** and **Vercel**. Do the parts in order. Nothing here deletes data, but
migrations `0001`–`0006` can only be run **once** on a database (they create tables/types). If a run stops with "already exists",
that migration was already applied: skip it and continue with the next file. Never run `0001` on a database that already holds students.

## Part 1 — Vercel environment variables
Vercel → your CRM project → Settings → Environment Variables → add for *Production* (and Preview), then **Redeploy**.

| Variable | Group | Purpose / where to get it | Belongs in | Needed now | Visibility |
|---|---|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | A+B | Supabase → Project Settings → API → *Project URL* | Vercel | Yes | Public |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | A+B | Same page → *anon public* key | Vercel | Yes | Public (safe by design; RLS protects data) |
| `SUPABASE_SERVICE_ROLE_KEY` | B | Same page → *service_role* key. Bypasses RLS | Vercel | Yes | **Server only — never share** |
| `NEXT_PUBLIC_APP_URL` | A | Your live URL, e.g. `https://eject-sru.vercel.app` (used in invite links) | Vercel | Yes | Public |
| `CRON_SECRET` | C | Make one: any 32+ random characters (e.g. a password-manager generated string, or `openssl rand -hex 32`) | Vercel **and** Supabase Vault (as `crm_cron_secret`) | Yes | **Server only** |
| `WEBSITE_INGEST_TOKEN` | F (website leads) | Random token; must equal `CRM_LEAD_TOKEN` on your landing page | Vercel | When website form is connected | Server only |
| `WEBSITE_WEBHOOK_SECRET` | F | Optional HMAC secret; equals `LEAD_WEBHOOK_SECRET` on the landing page | Vercel | Optional | Server only |
| `FORMSPREE_WEBHOOK_TOKEN` | F | Optional shared token for Formspree forwarding (paid plan) | Vercel | Optional | Server only |
| `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` | D | Meta developer app (Lead Ads). Verify token = any string you choose | Vercel | Later | Server only |
| `META_GRAPH_API_VERSION` | D | Default `v21.0` | Vercel | No | Server only |
| `META_MARKETING_ACCESS_TOKEN`, `META_AD_ACCOUNT_ID` | D/F | Ad-spend reporting (optional) | Vercel | Later | Server only |
| `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID` | E | WhatsApp Business Cloud API (Meta) | Vercel | Later | Server only |
| `AI_CALLING_WEBHOOK_SECRET` | F | Future AI-calling provider | Vercel | No | Server only |
| `NEXT_PUBLIC_CAMPAIGN_START` | F | Optional date for campaign dashboards | Vercel | No | Public |

Blank optional variables are fine: the CRM builds and deploys, and those integrations show **Not Configured**.
Supabase Vault (Part 4) holds only two secrets: `crm_app_url` and `crm_cron_secret`.

## Part 2 — Supabase Auth settings
Dashboard → **Authentication → Sign In / Providers → Email**: keep Email on, turn **off** "Allow new users to sign up".
**Authentication → URL Configuration**: Site URL = your `NEXT_PUBLIC_APP_URL`; add redirect URL `https://YOUR-APP/auth/callback`.

## Part 3 — Extensions and migrations
1. **Database → Extensions**: search and enable **pg_cron** and **pg_net**. (Vault is on by default; `pg_trgm` is enabled by migration 0001.)
2. **SQL Editor → New query**. For each file below, in this order, open the file from the GitHub repo (`supabase/migrations/…`), copy all of it, paste, click **Run**. Expect "Success. No rows returned".

| Order | File | Creates |
|---|---|---|
| 1 | `0001_schema.sql` | extension pg_trgm, enums, `user_profiles`, `leads`, `lead_assignments`, `lead_status_history`, `lead_notes`, `call_logs`, `follow_ups`, `notifications`, `webhook_events`, WhatsApp, applications/admissions, `audit_logs`, `app_settings`… |
| 2 | `0002_rls.sql` | Row-level security (admin vs counsellor) and the **Realtime** publication |
| 3 | `0003_functions.sql` | Lead assignment, status/call-outcome/follow-up functions, pipeline rules |
| 4 | `0004_ingest.sql` | De-duplicating lead ingestion (website, Meta, WhatsApp) |
| 5 | `0005_analytics.sql` | Dashboard and campaign analytics functions |
| 6 | `0006_reminders_and_lockdown.sql` | Reminder function, function privilege lockdown |
| 7 | `0007_supabase_cron.sql` | `cron_job_runs`, `crm_cron_run`, `crm_cron_call`, the 3 scheduled jobs (needs pg_cron/pg_net on, and Vault secrets from Part 4 to *run* the HTTP job) |
| 8 | `0008_fix_function_permissions.sql` | Grants dashboards/analytics RPCs to signed-in users (admin-only ones keep their admin check). Safe if you already ran the four manual `GRANT`s |
| 9 | `0009_cron_auth_hardening.sql` | Hardened cron HTTP call (cleans pasted secrets), `crm_cron_diagnose()`, atomic webhook-retry claim |
| 10 | `0010_fix_counsellor_provisioning.sql` | Table privileges for the server's secret key (counsellor creation, webhook log, cron log) and orphan-login healing |
| 11 | `0011_bulk_lead_import.sql` | Bulk Excel/CSV import: `import_batches` / `import_rows` staging (admin-only), additive lead columns (`profile`, `source_detail`, `import_batch_id`), the admin-only `crm_import_*` functions and a daily `sru-crm-import-retention` pg_cron cleanup. Additive and safe to re-run |
| 12 | `0012_test_data_management.sql` | Test-data flag and safe cleanup (admin-only `crm_test_cleanup_preview` / `_execute`, `crm_set_batch_test_flag`, `crm_assignment_audit`), Production/Test/All scope on the dashboard KPI functions, current-state dashboard metrics, daily-capacity enforcement for single-counsellor and column imports, and a database guard that blocks outbound WhatsApp to test leads. Additive and safe to re-run; **nothing is deleted when it is applied** |
| 13 | `0013_fix_scoped_dashboard_functions.sql` | **Corrective and self-contained.** Creates the three-argument `(p_from, p_to, p_scope)` analytics functions the app calls (dashboard stats, charts, sources, campaigns, team performance), keeps the two-argument originals, re-creates everything 0012 intended (capacity enforcement, test-data flag, cleanup, assignment audit) and adds the admin-only `crm_schema_compat()` report. Safe on a database with a missing, partial or complete 0012; idempotent; ends with a PostgREST schema reload. Verify with `docs/sql/verify_0013.sql` |
| 14 | `0014_import_batch_management.sql` | Dashboard **Manage Imports**: admin-only `crm_import_batches_overview`, `crm_import_cleanup_preview` and `crm_import_cleanup_execute` (previewed, phrase-confirmed, transactional deletion of the leads created by one or several import batches, with protection of genuine records), cleanup status columns on `import_batches`, and an extended `crm_schema_compat()`. Additive and safe to re-run; **applying it deletes nothing**. Verify with `docs/sql/verify_0014.sql` |
| 15 | `0015_test_scope_and_import_cleanup_consistency.sql` | Complete test-data isolation: scope-aware `crm_nav_counts(p_scope)` and `crm_team_snapshot(p_scope)`, **separate production/test daily capacity** (test assignments no longer consume production capacity in auto-assignment, imports and the Lead Assignment page), cumulative import-cleanup history (deleted / protected / remaining, cleaned by). Changes no data. Safe to re-run. Verify with `docs/sql/verify_0015.sql`. |
| 16 | `0016_unrestricted_lead_distribution.sql` | **Daily capacity is now an informational daily lead target, never a limit.** Bulk import (AUTO / SINGLE / COLUMN), automatic assignment and the new *Distribute all unassigned evenly* (preview + chunked execution: `crm_distribute_unassigned_preview`, `crm_distribute_unassigned_chunk`) ignore targets; AUTO distributes equally (max difference 1, rotating start). Closed/invalid leads and unavailable/deactivated counsellors are never assigned. Changes no data. Safe to re-run. Verify with `docs/sql/verify_0016.sql`. |
| 17 | `0017_manual_and_bulk_lead_deletion.sql` | **Administrator-only individual and bulk lead deletion.** `crm_lead_delete_preview` / `crm_lead_delete_execute`: permanent, transactional, idempotent deletion of the selected leads and their dependents. Admissions, payment/fee-verified and production application records are protected with no bypass; production leads with genuine activity need explicit confirmation. Import History is updated without double counting; every deletion is audited (no student data). Run `docs/sql/verify_0017.sql` afterwards (every row `ok = true`). Re-runnable. |
| 18 | `0018_fix_manual_lead_deletion.sql` | **Fixes lead deletion errors in production.** Re-creates `crm_lead_delete_preview` (now read-only/STABLE) and `crm_lead_delete_execute` without transaction-scratch tables (which depended on the TEMP privilege). Same names, signatures, grants and protection rules; changes no data; re-runnable. Run `docs/sql/verify_0018.sql` afterwards: every row `ok = true`, and its last query is a read-only dry run of the real preview. |
| 19 | `0019_online_offline_application_management.sql` | **Online and offline admission applications with PDF generation.** Extends `applications` (method, status, form data, immutable submitted snapshot, permanent number `SRU-APP-2027-000001`), adds `application_documents` and an append-only `application_history`, and the `crm_application_*` functions (authenticated only; counsellors limited to assigned leads; approval never confirms an admission). Additive and re-runnable. Run `docs/sql/verify_0019.sql` afterwards: every row `ok = true`. **Documents** are stored in the private Storage bucket `application-documents` (created automatically on first upload; it must stay private). Uploads and downloads go through the server with the service-role key, so `SUPABASE_SERVICE_ROLE_KEY` must be set in Vercel (it already is for provisioning). |
| 20 | `0020_fix_application_creation_workflow.sql` | **Method-first application creation and direct new-student registration.** Adds `crm_application_start_new` (student + application created together in one transaction, with duplicate protection that never merges or reveals other counsellors' students). **Fixes two defects in 0019:** submitting an application that completes an empty lead field failed with `malformed array literal`, and a stale draft save raised SQLSTATE 40001 which PostgREST retries forever (the form hung on “Saving…”). `crm_schema_compat()` can now also be run by a database administrator in the SQL Editor. Additive and re-runnable. Run `docs/sql/verify_0020.sql` afterwards: every row `ok = true` (it runs in the SQL Editor as-is; `verify_0019.sql` was also made SQL-Editor safe). |

`0007` is safe to re-run. If it prints "pg_cron is not enabled", enable the extension (step 1) and run `0007` again.
Check: `select count(*) from public.user_profiles;` runs without error (returns 0 on a new project).

## Part 4 — Vault secrets (SQL Editor)
Replace the two placeholder values with your real ones, then run. Never paste real values into GitHub or chat.
```sql
select vault.create_secret('https://eject-sru.vercel.app', 'crm_app_url');
select vault.create_secret('PASTE_THE_SAME_VALUE_AS_VERCEL_CRON_SECRET', 'crm_cron_secret');
```
Check names only (values stay hidden): `select name from vault.secrets where name like 'crm_%';` → 2 rows.
To change a value later: `select vault.update_secret(id, 'new-value') from vault.secrets where name = 'crm_cron_secret';`
Do not run `create_secret` twice for the same name.

## Part 5 — First administrator (no public sign-up)
1. **Authentication → Users → Add user → Create new user**: enter the admin email and a strong password (12+ chars, letters and numbers), tick **Auto Confirm User**. Copy the new user's **UID**.
2. SQL Editor (use the real UID, name and email):
```sql
insert into public.user_profiles (id, full_name, email, role)
values ('PASTE-UID-HERE', 'Admissions Admin', 'admin@example.edu', 'ADMIN');
```
   Roles in this app are exactly `ADMIN` and `COUNSELLOR`. (Alternative with a computer: `npm run create-admin` does both steps.)
3. Open `https://eject-sru.vercel.app/login`, sign in. You land in the **Admin** workspace. Check: `select email, role, is_active from public.user_profiles;` shows `ADMIN`, `true`.
4. Counsellors: in the CRM go to **Counsellors** (admin menu), click **Add counsellor**, choose *Send an invitation email* (recommended) or *Set a temporary password*. The app creates the login and the `COUNSELLOR` profile for you.

## Part 6 — Verify the scheduled jobs
```sql
select jobname, schedule, active from cron.job where jobname like 'sru-crm-%' order by jobname;
```
Expect exactly 3 rows: `sru-crm-overdue-followups` `*/15 * * * *`, `sru-crm-upcoming-reminders` `*/5 * * * *`, `sru-crm-webhook-retries` `*/5 * * * *`, all `active = true`.

Wait ~10 minutes, then:
```sql
select job, status, started_at, error from public.cron_job_runs order by id desc limit 20;
select id, status_code, error_msg, created from net._http_response order by created desc limit 5;
```
Expect `reminders:upcoming` / `reminders:overdue` rows with `OK`, `webhook-retries` rows `ENQUEUED`, then `webhook-retries:run` `OK`, and `status_code = 200`.

## Part 6b — Prove the cron call works (expect HTTP 200)
```sql
select public.crm_cron_call('webhook-retries', '/api/cron/webhook-retries');   -- returns a request id
-- wait ~10 seconds, then:
select id, status_code, left(content, 120) as body from net._http_response order by id desc limit 3;
```
Expect `status_code = 200` and a body like `{"ok":true,"retried":0,"recovered":0,"failed":0}`.
If it is **401**, the body tells you why: `secret_mismatch` (values differ), `missing_header`, `malformed_header`; **503** `not_configured` means `CRON_SECRET` / `SUPABASE_SERVICE_ROLE_KEY` is missing in Vercel.
For a mismatch run `select jsonb_pretty(public.crm_cron_diagnose());` and compare `crm_cron_secret.fingerprint` with `expected_fp` in the Vercel log line `cron_auth_failed` (Vercel → project → Logs): equal means same secret; different means Vercel's `CRON_SECRET` is not the value stored in Vault (check the variable is set for **Production** and that the deployment is newer than the change). Fingerprints are 8 characters of a one-way hash, not the secret.

## Part 7 — Real-time test
Sign in as admin → create a manual lead → assign it to a counsellor. In a second browser (counsellor login) the lead appears without refreshing; change its status and the admin dashboard updates live.

## Troubleshooting
| Symptom | Fix |
|---|---|
| `type … already exists` / `relation … already exists` | That migration already ran. Skip to the next file. |
| `schema "cron" does not exist` / warning from 0007 | Enable **pg_cron**, re-run `0007`. |
| `cron_job_runs` shows `Vault secrets … not set` | Run Part 4. |
| `status_code` 401 | `crm_cron_secret` differs from Vercel `CRON_SECRET` — update the Vault secret or the Vercel variable (redeploy after changing Vercel). |
| `status_code` 503 | `CRON_SECRET` or `SUPABASE_SERVICE_ROLE_KEY` missing in Vercel; redeploy. |
| `status_code` 404 / no response | `crm_app_url` wrong, or the deployment doesn't include `/api/cron/webhook-retries` yet. |
| Login works but no menu / redirect loop | The user has no `user_profiles` row (Part 5 step 2) or `is_active` is false. |
| Invite emails not arriving | Check Authentication → URL Configuration and email rate limits, or create counsellors "with password". |

| Import page says "function crm_import_create_batch … does not exist" or `import_batches` is missing | Run `0011_bulk_lead_import.sql` (Part 3, row 11). |
| Creating a counsellor says "database permissions are incomplete" | Run `0010_fix_counsellor_provisioning.sql`. The message ends with a `ref xxxxxxxx`; search Vercel logs for it (`counsellor_provisioning`) to see the failing stage and error code. |

## Bulk lead import (Excel / CSV)
* Admin only: **All Leads → Import leads** (or **Import & Export**). History: **Lead Management → Import History**.
* Limits: `.xlsx` or `.csv` (UTF-8), up to 4 MB (Vercel's request limit) and 10,000 data rows per file, 60 columns, 40 MB decompressed. Larger lists: split the file.
* Imports run in small chunks (100 rows per request) driven by the open browser tab; they are resumable from Import History and idempotent (a replayed row never creates a second lead or enquiry). Nothing here uses Vercel Cron.
* Staged rows are private (no client can read them). Student data in a row is cleared as soon as the row succeeds; invalid and failed rows are kept 30 days for correction, then scrubbed by the `sru-crm-import-retention` pg_cron job (`select * from cron.job where jobname = 'sru-crm-import-retention';`).
* Importing never sends a WhatsApp message, e-mail or call, and is not consent to market: the file's **Consent Status** column is recorded per student.


## Data Management and test-data cleanup (Settings → Data Management, admins only)

- **Nothing is cleaned up automatically.** Applying `0012` or deploying never deletes anything.
- **Assignment audit**: shows totals, each counsellor's daily capacity and remaining capacity, assignments by method, days where a counsellor exceeded capacity, and the assignment mode of recent imports.
- **Capacity**: *Auto-assign* always respects each counsellor's remaining daily capacity. *Assign all to one counsellor* and *Counsellor column* now also stop at the daily capacity and leave the excess unassigned, unless the administrator ticks "Ignore the counsellor's daily capacity" in the import wizard. *Keep unassigned* never assigns.
- **Test flag**: an import can be marked "This is a TEST import", or an existing batch can be marked/unmarked on the Data Management page. Test leads show a TEST badge, are excluded from production KPIs by default (dashboard scope: Production / Test / All), and cannot receive outbound WhatsApp. Internal follow-ups and simulated call outcomes still work.
- **Cleanup**: choose a batch, review the preview (leads, enquiries, assignments, call logs, follow-ups, status history, applications, notifications, duplicate-review records and other dependents), then type `DELETE TEST DATA`. A lead is only eligible if it is in that batch **and** its name starts with TEST **and** it has the "TEST DATA — DO NOT CONTACT" remark **and** its email is blank or on example.com/.org/.net. Leads with a verified admission, an enquiry from outside the batch, or an inbound WhatsApp message are excluded and listed for manual review. The deletion is one transaction, is audited (`TEST_DATA_CLEANED`, counts only, no personal data), and the import batch history is kept and marked "test data cleaned up". Users, profiles, settings, integrations, cron jobs and genuine student data are never touched.


## Database compatibility check
Settings → Data Management → *Database compatibility* lists any function, argument signature, permission, column or trigger the deployed application needs but the database lacks, and names the migration to apply. Dashboard errors caused by a missing function now say "Database update required" instead of showing empty figures. Read-only SQL check for the SQL Editor: `docs/sql/verify_0013.sql` (every row must show `ok = true`).


## Manage Imports (dashboard, administrators only)
Admissions Dashboard → **Manage Imports** lists every import with live figures. Per batch: View details, Import report (download), Mark as test data / Return to production, and **Delete imported leads** (several batches can be selected at once).
- **Delete imported leads** deletes the CRM records the batch created, after a preview and a separate confirmation where you type `DELETE IMPORTED LEADS`. The server re-checks your role, the phrase and that the previewed counts still hold; if anything changed it deletes nothing and shows a fresh preview. It runs as one transaction.
- **Import history is always kept** (batch marked *Cleaned up* or *Partially cleaned up*). **Uploaded file contents** are cleared by the retention job and are not affected.
- **Protected** (never deleted): any admission record, an enquiry from another source or another (unselected) import, an inbound WhatsApp message and — for production batches — applications, any WhatsApp message, recorded calls, follow-ups, counsellor notes and later status changes. Manually reassigned leads and possible duplicates of other students go to *manual review* and are not deleted. A student who already existed and appears again in a file is never deleted: only that batch's repeat enquiry is removed.
- **Test batches** (marked as test data): test call logs, follow-ups and applications are removed with the lead; the hard protections above still apply, and a lead that is not flagged as test data is never deleted.
- There is no force-delete option, and nothing is deleted when migrations are applied or the app is deployed.
