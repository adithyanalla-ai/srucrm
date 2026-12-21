# Facebook Messenger + Instagram DM — setup guide (Social Inbox, migration 0027)

Official Meta APIs only (Messenger Platform + Instagram Messaging). No scraping, no personal-account access.
**Nothing is switched on by deploying this code.** Messages start flowing only after you finish the steps below, and the CRM never sends a
message unless `META_MESSAGING_SEND_ENABLED=true` *and* a staff member presses Send.

## 1. How it works

| Piece | What it does |
|---|---|
| `POST /api/webhooks/meta-messaging` | Receives Messenger (`object: page`) and Instagram (`object: instagram`) events. Verifies `X-Hub-Signature-256` with `META_APP_SECRET` over the raw body, stores every event durably first (`webhook_events`), then ingests it. Always answers 200 once stored. |
| `GET /api/webhooks/meta-messaging` | Meta's verification handshake (`hub.verify_token`). |
| `crm_social_ingest` (SQL) | Idempotent on the Meta message id. Creates/updates the **conversation** (unique per account + sender id), stores the message, counts unread, notifies. **A message never creates a lead.** |
| Social Inbox | `/admin/social-inbox`, `/counsellor/social-inbox`. Convert → uses the normal lead pipeline (duplicate detection, immutable Lead ID, assignment) or link to an existing lead. |
| Recovery | Failed events are retried by the existing 5-minute Supabase Cron job (`/api/cron/webhook-retries`); exponential back-off, 8 attempts, then an administrator alert on the Integrations page. |

Messaging window: free-form replies are allowed within **24 hours** of the student's last message (Meta rule). With `META_HUMAN_AGENT_ENABLED=true` and the Human Agent feature approved, 7 days.

## 2. Environment variables (Vercel → Project → Settings → Environment Variables)

| Name | Required | Notes |
|---|---|---|
| `META_APP_SECRET` | yes | Meta app → Settings → Basic → App secret. Also used by Lead Ads. |
| `META_MESSAGING_VERIFY_TOKEN` | yes* | Any long random string you choose; paste the same value in Meta's webhook form. *Falls back to `META_VERIFY_TOKEN` if unset.* |
| `META_MESSAGING_PAGE_ID` | yes | Numeric Facebook Page id. |
| `META_MESSAGING_PAGE_ACCESS_TOKEN` | yes | Long-lived **Page** access token (also used for the linked Instagram account). Server-side only. |
| `META_INSTAGRAM_ACCOUNT_ID` | for Instagram | Instagram professional account id linked to the Page (the `instagram_business_account.id`). Only events from this id (and the Page id) are accepted. |
| `META_MESSAGING_SEND_ENABLED` | optional | `true` to allow replies from the CRM. **Default off.** |
| `META_HUMAN_AGENT_ENABLED` | optional | `true` only after Meta approved the *Human Agent* feature. |
| `META_GRAPH_API_VERSION` | optional | Defaults to `v21.0`. |
| `META_APP_ID` | optional | Reserved for token-debug tooling; not required by the code. |

`META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN` (Lead Ads) stay as they are; the Lead Ads card is kept but inactive.

## 3. Webhook callback URLs

* Callback URL (both products): `https://eject-sru.vercel.app/api/webhooks/meta-messaging`
* Verify token: the value of `META_MESSAGING_VERIFY_TOKEN`
* Messenger → object **Page**, fields: `messages`, `message_deliveries`, `message_reads`, `message_echoes` (and `messaging_postbacks` – ignored today)
* Instagram → object **Instagram**, field: `messages` (add `message_reactions` / `messaging_seen` later if wanted)

## 4. Required Meta permissions

`pages_messaging`, `pages_manage_metadata`, `pages_show_list`, `pages_read_engagement` (history sync), `instagram_basic`, `instagram_manage_messages`
(Instagram API with Facebook Login). Optional feature: **Human Agent** (7-day replies). Tester/admin roles can use all of these in *Development mode* without App Review.

## 5. Step by step

1. **Apply migration 0027** in the Supabase SQL Editor (`supabase/migrations/0027_social_messaging_inbox.sql`), then run `docs/sql/verify_0027.sql` → 20 rows, all `ok = true`. *Do this before deploying the new CRM build.*
2. **Meta Developer App**: developers.facebook.com → My Apps → Create App → type **Business** → add products **Messenger** and **Instagram** (Instagram API with Facebook Login) and **Webhooks**. Note the App ID / App secret.
3. **Link accounts**: the Instagram account `sruraipurofficial` must be a *professional* (Business/Creator) account linked to the SRU Facebook Page (Page → Settings → Linked accounts). In the Instagram app: Settings → Messages and story replies → Message controls → *Allow access to messages* (Connected tools).
4. **Page token**: Messenger → Settings → Access tokens → add the Page → generate token (grant the permissions above); exchange for a long-lived/never-expiring Page token. Put it in `META_MESSAGING_PAGE_ACCESS_TOKEN`. Page id → `META_MESSAGING_PAGE_ID`.
5. **Instagram id**: `GET /{page-id}?fields=instagram_business_account` with the token → `META_INSTAGRAM_ACCOUNT_ID`.
6. **Set the Vercel variables**, redeploy.
7. **Webhooks**: Webhooks product → *Page* → Subscribe to this object → callback URL + verify token → subscribe `messages`, `message_deliveries`, `message_reads`, `message_echoes`. Repeat for *Instagram* → `messages`. Meta calls the GET handshake; it must return 200.
8. **Subscribe the Page**: CRM → Integrations → Facebook Messenger → *Subscribe Page* (or `POST /{page-id}/subscribed_apps`).
9. **Verify in the CRM**: Integrations → *Test connection* on both cards. Instagram stays "Not confirmed" for the webhook until its first real event arrives — the CRM never claims Connected without evidence.
10. Send a test message **from a personal account that is an app Tester** to the Page / Instagram account. It must appear in the Social Inbox within seconds.
11. Optional, when ready: set `META_MESSAGING_SEND_ENABLED=true`, redeploy, reply to your own test conversation.

## 6. App Review / Business Verification

* **Development mode** (no review): works only for people with a role on the app (admins, developers, testers). Use this for the first tests.
* **Live mode** (real students) needs **Advanced Access** for `pages_messaging`, `instagram_manage_messages`, `pages_manage_metadata`, `pages_show_list`, `instagram_basic` (and `pages_read_engagement` for history sync) → App Review with a screencast of the Social Inbox replying to a test message, a privacy-policy URL and data-deletion instructions URL.
* **Business Verification** of the SRU / Eject Solutions business in Meta Business Settings is required for Advanced Access.
* **Human Agent** is a separate request (needed only for replies after 24 h, up to 7 days).
* Meta may take days; plan accordingly. Until live, only role-holders' messages arrive.

## 7. Health, recovery and troubleshooting

* Integrations page: per platform → webhook URL, last message received, pending/failed events, whether CRM replies are enabled, credential/permission errors. *Test connection*, *Subscribe Page*, *Retry failed events*, *Sync recent history* are admin-only.
* A token that expired/lost permission turns the card to **Permission Required** and notifies administrators (daily de-duplicated).
* History sync (`Sync recent history`) imports at most 25 conversations × 25 messages per click through the official Conversations API as *historical* (no unread counts, no notifications). Run it only after you decided private history may be imported.
* Attachments: only metadata is shown to the browser; files are streamed by the server from Meta's CDN hosts. Meta links expire — old attachments may show "no longer available".

## 8. Production verification checklist

- [ ] `verify_0027.sql` all true (and 0023/24, 0025, 0026 scripts still true)
- [ ] Vercel build is on the commit that contains the Social Inbox
- [ ] Webhook GET handshake succeeded in the Meta dashboard
- [ ] Integrations → both cards: *Test connection* OK, no secret values visible
- [ ] Test message from a Tester account appears (conversation, not lead), unread badge on the sidebar and the dashboard card
- [ ] Re-delivery of the same event creates no duplicate message (Meta dashboard → *Test* twice)
- [ ] Assign to a counsellor → they see only their conversations; another counsellor sees none
- [ ] Convert (collect a mobile first) → lead appears in All Leads / New Leads / counsellor dashboard with an immutable Lead ID; conversation shows the link
- [ ] Same student by website + Instagram → matched/flagged in Duplicate Review, never auto-merged
- [ ] With `META_MESSAGING_SEND_ENABLED` off, Send explains it is disabled; after enabling, a reply to your own test chat arrives
- [ ] Revoking the token turns the card to Permission Required
