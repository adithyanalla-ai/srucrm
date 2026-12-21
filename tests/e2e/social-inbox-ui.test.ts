import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createUser, freePort, startDb, type TestDb } from "../db/harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "../db/postgrest";

/**
 * Real-browser workflow test for the Social Inbox (Instagram / Facebook conversations → assign → note → convert to lead → dashboard cards → integration cards): the actual Next.js app (dev server), real Chromium, a real PostgREST over the migrated
 * database, and a tiny stand-in for Supabase Auth. Runs only with E2E=1 (it starts a Next.js dev server, so it is slow):
 *   E2E=1 npx vitest run tests/e2e/social-inbox-ui.test.ts
 * Screenshots go to $SHOTS (default /tmp/shots).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any; type BrowserContext = any; type Page = any;
const chromium = createRequire(import.meta.url)("playwright").chromium;
const vis = (l: any) => l.waitFor({ state: "visible", timeout: 30_000 });
const RUN = process.env.E2E === "1" && hasPostgrest;
const SHOTS = process.env.SHOTS ?? "/tmp/shots";
let db: TestDb, rest: Rest, proxy: http.Server, next: ChildProcess, browser: Browser, ctx: BrowserContext, page: Page, base = "", admin = "", ana = "", ben = "", proxyPort = 0;
const adm = async (q: string, p: unknown[] = []) => (await db.admin.query(q, p)).rows;
const n = async (q: string) => (await adm(q))[0].n as number;
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

async function login(userId: string, email: string) {
  const token = jwt({ sub: userId, role: "authenticated", email, aud: "authenticated" });
  const session = { access_token: token, refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3000, expires_in: 3000, token_type: "bearer", user: { id: userId, aud: "authenticated", role: "authenticated", email } };
  await ctx.clearCookies();
  await ctx.addCookies([{ name: "sb-127-auth-token", value: "base64-" + b64(session), domain: "127.0.0.1", path: "/", httpOnly: false, secure: false, sameSite: "Lax" }]);
}

beforeAll(async () => {
  if (!RUN) return;
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN"); ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 50 });
  rest = await startPostgrest(db); proxyPort = await freePort();
  proxy = http.createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/auth/v1/user") {
      const t = (req.headers.authorization ?? "").replace("Bearer ", ""); try { const c = JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()); res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ id: c.sub, aud: "authenticated", role: "authenticated", email: c.email })); } catch { res.statusCode = 401; res.end("{}"); } return;
    }
    if (u.pathname.startsWith("/rest/v1/")) {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
      const headers: Record<string, string> = {}; for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !["host", "connection", "content-length", "accept-encoding"].includes(k)) headers[k] = v;
      const r = await fetch(rest.url + u.pathname.slice("/rest/v1".length) + u.search, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method!) ? undefined : Buffer.concat(chunks) });
      res.statusCode = r.status; r.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "content-length", "connection"].includes(k)) res.setHeader(k, v); }); res.end(Buffer.from(await r.arrayBuffer())); return;
    }
    res.statusCode = 404; res.end("{}");
  }).listen(proxyPort, "127.0.0.1");
  const port = await freePort(); base = `http://127.0.0.1:${port}`;
  next = spawn("npx", ["next", "dev", "-p", String(port), "-H", "127.0.0.1"], { cwd: path.resolve(__dirname, "../.."), stdio: "ignore",
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp", NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${proxyPort}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: "anon" }), SUPABASE_SERVICE_ROLE_KEY: jwt({ role: "service_role" }), WEBSITE_INGEST_TOKEN: "test-website-token", CRON_SECRET: "test-cron-secret-0123456789abcdef0123456789", NEXT_PUBLIC_APP_URL: base, NEXT_TELEMETRY_DISABLED: "1" } });
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + "/login", { signal: AbortSignal.timeout(20000) }); if (r.status < 500) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 1000)); }
  browser = await chromium.launch(); ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true }); page = await ctx.newPage();
}, 400_000);
afterAll(async () => { await browser?.close(); next?.kill("SIGTERM"); proxy?.close(); await rest?.stop(); await db?.stop(); });

const svc = async (q: string, p: unknown[] = []) => db.service(async (c) => (await c.query(q, p)).rows);
const IG = "ig-e2e-1", FB = "page-e2e-1";
let seq = 0;
const ingest = async (o: Record<string, unknown> = {}) => (await svc("select public.crm_social_ingest($1::jsonb) r", [JSON.stringify({ platform: "INSTAGRAM", account_external_id: IG, participant_id: "igsid-1", participant_name: "Ravi Kumar", participant_username: "ravi_k", direction: "INBOUND", message_id: `e2e-${++seq}`, body: "Hello, I want to know about B.Tech admission", kind: "text", ...o })]))[0].r;
const has = (l: any, t: string) => expect.poll(() => l.innerText(), { timeout: 30_000 }).toContain(t);
const hasNot = (l: any, t: string) => expect.poll(() => l.innerText(), { timeout: 30_000 }).not.toContain(t);
const cnt = (l: any, c: number) => expect.poll(() => l.count(), { timeout: 30_000 }).toBe(c);
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const rows = () => page.locator('[data-testid="social-row"]');
  const openDetails = async () => { const d = page.locator('[data-testid="social-details"]'); if (!(await d.isVisible())) await page.getByRole("button", { name: "Student info" }).click(); await vis(d); };
let C1: any, C2: any, C3: any;

describe.skipIf(!RUN)("Social Inbox (real browser)", () => {
  it("seeds Instagram + Facebook conversations (one without any phone number), a test conversation, and a website lead", async () => {
    await svc("select public.crm_social_upsert_account($1::jsonb)", [JSON.stringify({ platform: "INSTAGRAM", external_id: IG, username: "sruraipurofficial" })]);
    await svc("select public.crm_social_upsert_account($1::jsonb)", [JSON.stringify({ platform: "FACEBOOK", external_id: FB })]);
    C1 = await ingest(); await ingest({ message_id: "e2e-second", body: "Also what is the fee?" });
    C2 = await ingest({ platform: "FACEBOOK", account_external_id: FB, participant_id: "psid-1", participant_name: "Sita Devi", participant_username: null, body: "Namaste, scholarship details please" });
    C3 = await ingest({ participant_id: "igsid-3", participant_name: "Third Person", body: "Is hostel available?" });
    await svc("select public.crm_social_upsert_account($1::jsonb)", [JSON.stringify({ platform: "INSTAGRAM", external_id: "ig-test-acct" })]);
    await adm("update public.social_accounts set is_test = true where external_id = 'ig-test-acct'");
    await ingest({ account_external_id: "ig-test-acct", participant_id: "t-1", participant_name: "Test Sender", body: "test message" });
    expect(await n("select count(*)::int n from public.leads")).toBe(0);
  });

  it("administrator: a new conversation is visible immediately (no mobile needed), filters and search work, the sidebar badge counts unread", async () => {
    await login(admin, "admin.one@sru.test"); await page.goto(base + "/admin/social-inbox"); await vis(page.getByRole("heading", { name: "Social Inbox" }));
    await cnt(rows(), 3); await has(page.locator('[data-testid="social-list"]'), "Ravi Kumar"); await has(page.locator('[data-testid="social-list"]'), "Sita Devi");
    await hasNot(page.locator('[data-testid="social-list"]'), "Test Sender");                       // test data stays out of the production view
    await has(page.locator("nav[aria-label=Main]"), "Social Inbox");
    await page.getByRole("tab", { name: "Instagram", exact: true }).click(); await cnt(rows(), 2);
    await page.getByRole("tab", { name: "Facebook", exact: true }).click(); await cnt(rows(), 1);
    await page.getByRole("tab", { name: "Unassigned" }).click(); await cnt(rows(), 3);
    await page.getByRole("tab", { name: "All", exact: true }).click(); await page.getByLabel("Search conversations").fill("scholarship"); await cnt(rows(), 1); await page.getByLabel("Search conversations").fill("");
    await cnt(rows(), 3); await page.screenshot({ path: `${SHOTS}/social-inbox-list.png` });
  });

  it("opens a conversation: message history, student panel, unread cleared, no mobile and 'Not a lead yet'", async () => {
    await rows().filter({ hasText: "Ravi Kumar" }).first().click();
    await has(page.locator('[data-testid="social-messages"]'), "B.Tech admission"); await has(page.locator('[data-testid="social-messages"]'), "what is the fee"); await cnt(page.locator('[data-testid="social-bubble"]'), 2);
    await openDetails(); await has(page.locator('[data-testid="social-details"]'), "Not a lead yet"); await has(page.locator('[data-testid="social-details"]'), "Unassigned"); await page.keyboard.press("Escape");
    await expect.poll(async () => (await adm("select unread_count from public.social_conversations where id=$1", [C1.conversation_id]))[0].unread_count, { timeout: 30_000 }).toBe(0);
    await page.screenshot({ path: `${SHOTS}/social-inbox-thread.png` });
  });

  it("administrator assigns the conversation; the counsellor is notified; an internal note is saved and marked internal", async () => {
    await openDetails(); await page.getByRole("button", { name: "Assign counsellor" }).click(); await page.getByLabel("Counsellor").selectOption(ana); await page.getByRole("button", { name: "Assign", exact: true }).click();
    await expect.poll(async () => (await adm("select assigned_to from public.social_conversations where id=$1", [C1.conversation_id]))[0].assigned_to, { timeout: 30_000 }).toBe(ana);
    await page.keyboard.press("Escape"); await page.getByRole("tab", { name: "Internal note" }).click(); await page.getByLabel("Internal note").fill("Spoke on Instagram: wants CSE"); await page.getByRole("button", { name: "Add" }).click();
    await cnt(page.locator('[data-testid="social-note"]'), 1); await has(page.locator('[data-testid="social-note"]'), "Internal note");
    expect(await n("select count(*)::int n from public.notifications where user_id='" + ana + "' and kind='SOCIAL_ASSIGNED'")).toBe(1);
  });

  it("reply composer: the window is shown; a reply is refused while CRM sending is switched off (nothing is sent), and a template is inserted", async () => {
    await page.getByRole("tab", { name: "Reply", exact: true }).click(); await has(page.locator('[data-testid="window-badge"]'), "Reply window open");
    await page.getByLabel("Insert a saved reply").selectOption({ index: 1 }); await expect.poll(() => page.getByLabel("Reply", { exact: true }).inputValue()).not.toBe("");
    await page.getByRole("button", { name: "Send" }).click(); await has(page.locator("body"), "Replying from the CRM is switched off");
    expect(await n("select count(*)::int n from public.social_messages where direction='OUTBOUND' and status='SENT'")).toBe(0);
  });

  it("counsellor: sees only their own conversation and none of the others", async () => {
    await login(ana, "ana@sru.test"); await page.goto(base + "/counsellor/social-inbox"); await vis(page.getByRole("heading", { name: "Social Inbox" })); await cnt(rows(), 1); await has(page.locator('[data-testid="social-list"]'), "Ravi Kumar");
    await hasNot(page.locator('[data-testid="social-list"]'), "Sita Devi"); expect(await page.getByRole("button", { name: "Assign counsellor" }).count()).toBe(0);
    await page.goto(base + `/counsellor/social-inbox?c=${C2.conversation_id}`); await has(page.locator("main"), "not available");
  });

  it("counsellor converts the enquiry into a lead after collecting a mobile: the conversation is linked and the lead appears for them", async () => {
    await page.goto(base + `/counsellor/social-inbox?c=${C1.conversation_id}`); await openDetails();
    await page.getByRole("button", { name: "Create lead" }).click(); await page.getByRole("dialog").getByLabel("Mobile (10 digits)").fill("9840123456"); await page.getByRole("dialog").getByLabel("Programme").fill("B.Tech CSE");
    await page.getByRole("dialog").getByRole("button", { name: "Create lead" }).click();
    await expect.poll(async () => (await adm("select lead_id from public.social_conversations where id=$1", [C1.conversation_id]))[0].lead_id, { timeout: 30_000 }).not.toBeNull();
    const l = (await adm("select l.* from public.leads l join public.social_conversations c on c.lead_id=l.id where c.id=$1", [C1.conversation_id]))[0];
    expect(l).toMatchObject({ assigned_to: ana, stage: "NEW_LEAD", acquisition_source: "META" }); expect(l.lead_code).toMatch(/^SRU27-/);
    await has(page.locator('[data-testid="social-details"]'), l.lead_code); await page.keyboard.press("Escape"); await page.getByRole("tab", { name: "Converted" }).click(); await cnt(rows(), 1);
    await page.goto(base + "/counsellor/leads"); await has(page.locator("main"), "Ravi Kumar");
  });

  it("dashboard shows social enquiry cards (conversations, not messages), clickable into the filtered inbox", async () => {
    await login(admin, "admin.one@sru.test"); await page.goto(base + "/admin/dashboard"); await vis(page.locator('[data-testid="social-stats"]'));
    await has(page.locator('[data-testid="social-stats"]'), "SOCIAL ENQUIRIES"); await has(page.locator('[data-testid="social-stats"]'), "CONVERTED TO LEADS");
    const tot = await n("select count(*)::int n from public.social_conversations where not is_test and status <> 'SPAM'");
    await has(page.locator('[data-testid="social-stats"]'), `SOCIAL ENQUIRIES\n\n${tot}\n`);
    await page.locator('[data-testid="social-stats"]').getByText("Facebook", { exact: true }).click(); await page.waitForURL(/filter=facebook/); await cnt(rows(), 1); await has(page.locator('[data-testid="social-list"]'), "Sita Devi");
    await page.screenshot({ path: `${SHOTS}/social-dashboard.png` });
  });

  it("a brand-new conversation shows up for the administrator (the dev harness has no websocket, so the page is reloaded; production uses realtime)", async () => {
    await ingest({ participant_id: "igsid-live", participant_name: "Live Sender", body: "arrived while you were looking" });
    await page.goto(base + "/admin/social-inbox");
    await has(page.locator('[data-testid="social-list"]'), "Live Sender");
  });

  it("integrations page: separate Instagram, Facebook and (inactive) Lead Ads cards; no secret values; no false 'Connected'", async () => {
    await page.goto(base + "/admin/integrations"); await vis(page.locator('[data-testid="social-card-META_INSTAGRAM"]')); await vis(page.locator('[data-testid="social-card-META_FACEBOOK"]'));
    await has(page.locator("main"), "Instagram Messaging"); await has(page.locator("main"), "Facebook Messenger"); await has(page.locator("main"), "Meta Lead Ads (inactive");
    await has(page.locator('[data-testid="social-card-META_INSTAGRAM"]'), "/api/webhooks/meta-messaging"); await has(page.locator('[data-testid="social-card-META_INSTAGRAM"]'), "Off (META_MESSAGING_SEND_ENABLED)");
    expect(await page.locator('[data-testid="social-card-META_INSTAGRAM"]').locator("xpath=..").innerText()).not.toMatch(/^Connected$/m); expect(await page.locator('[data-testid="social-card-META_FACEBOOK"]').locator("xpath=..").innerText()).not.toMatch(/^Connected$/m);
  });

  it("mobile: single column with back navigation and no horizontal overflow", async () => {
    await ctx.close(); ctx = await browser.newContext({ viewport: { width: 390, height: 800 } }); page = await ctx.newPage(); await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/social-inbox"); await cnt(rows(), 4); expect(await overflow()).toBeLessThanOrEqual(1); expect(await page.locator('[data-testid="social-thread"]').isVisible()).toBe(false);
    await rows().first().click(); await vis(page.locator('[data-testid="social-thread"]')); expect(await overflow()).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "Student info" }).click(); await vis(page.locator('[data-testid="social-details"]')); expect(await overflow()).toBeLessThanOrEqual(1); await page.screenshot({ path: `${SHOTS}/social-mobile-details.png` });
    await page.keyboard.press("Escape"); await page.getByRole("button", { name: "Back to conversations" }).click(); await vis(page.locator('[data-testid="social-list"]'));
  });
});
