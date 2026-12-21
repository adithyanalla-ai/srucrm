import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createUser, freePort, startDb, type TestDb } from "../db/harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "../db/postgrest";

/**
 * Real-browser workflow test for deleting an application together with the student created for it (administrator direct, counsellor via approval): the actual Next.js app (dev server), real Chromium, a real PostgREST over the migrated
 * database, and a tiny stand-in for Supabase Auth. Runs only with E2E=1 (it starts a Next.js dev server, so it is slow):
 *   E2E=1 npx vitest run tests/e2e/application-lead-deletion-ui.test.ts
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

const asU = async (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
let seq = 0;
const register = async (u: string, method = "ONLINE") => (await asU(u, "select public.crm_application_start_new($1,$2::jsonb,'{}'::jsonb,null,false) r", [method, JSON.stringify({ full_name: `Walkin Person ${++seq}`, mobile: `9${String(840000000 + seq).padStart(9, "0")}`, programme: "B.Tech" })]))[0].r as { lead_id: string; lead_code: string; application: { id: string; reference_number: string } };
const leadCount = async (id: string) => n(`select count(*)::int n from public.leads where id='${id}'`);
const appCount = async (id: string) => n(`select count(*)::int n from public.applications where id='${id}'`);
const rowFor = (c: string) => page.locator('[data-testid="application-row"], [data-testid="application-card"]', { hasText: c }).first();
const has = (l: any, t: string) => expect.poll(() => l.innerText(), { timeout: 30_000 }).toContain(t);
const cnt = (l: any, c: number) => expect.poll(() => l.count(), { timeout: 30_000 }).toBe(c);
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
let R1: any, R2: any, R3: any, R4: any, EX = "", EXA: any;

describe.skipIf(!RUN)("Delete application and student lead (real browser)", () => {
  it("seeds students registered through applications, an existing student with a draft, and one with a recorded call", async () => {
    R1 = await register(ana); R2 = await register(ana); R3 = await register(ana); R4 = await register(admin);
    await adm("update public.leads set assigned_to=$2 where id=$1", [R4.lead_id, ben]);
    await adm("insert into public.call_logs (lead_id, counsellor_id, outcome, duration_seconds) values ($1,$2,'CONNECTED',60)", [R3.lead_id, ana]);
    EX = (await asU(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: "Existing Person", mobile: "9840999001", programme: "B.Tech" }), ana]))[0].r.lead_id;
    EXA = (await asU(ana, "select public.crm_application_create($1,'ONLINE','{}'::jsonb) r", [EX]))[0].r;
  });

  it("counsellor: the dialog offers both options for her own registered draft; 'application only' keeps the student in My Leads", async () => {
    await login(ana, "ana@sru.test");
    await page.goto(base + "/counsellor/leads", { waitUntil: "networkidle", timeout: 120_000 }); await has(page.locator("body"), R1.lead_code);
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 });
    await rowFor(R1.lead_code).getByTestId(`remove-${R1.application.id}`).click();
    const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    const scope = page.getByTestId("removal-scope"); await vis(scope);
    await has(scope, "Delete application only"); await has(scope, "Delete application and student lead"); await has(scope, "needs administrator approval");
    await page.screenshot({ path: `${SHOTS}/lead-deletion-counsellor-dialog.png` });
    await dlg.getByRole("checkbox").check(); await page.getByRole("button", { name: "Delete application", exact: true }).click();
    await cnt(rowFor(R1.lead_code), 0);
    expect(await appCount(R1.application.id)).toBe(0); expect(await leadCount(R1.lead_id)).toBe(1);
    await page.goto(base + "/counsellor/leads", { waitUntil: "networkidle", timeout: 120_000 }); await has(page.locator("body"), R1.lead_code);          // still listed
  });

  it("counsellor: an existing student, or one with history, cannot be deleted with the draft — the option is disabled and explains why", async () => {
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 });
    for (const [code, id, why] of [[(await adm("select lead_code from public.leads where id=$1", [EX]))[0].lead_code, EXA.id, "existing student record"], [R3.lead_code, R3.application.id, "calls are recorded"]] as const) {
      await rowFor(code).getByTestId(`remove-${id}`).click(); const scope = page.getByTestId("removal-scope"); await vis(scope);
      await has(scope, why); expect(await scope.getByRole("radio", { name: /student lead/ }).isDisabled()).toBe(true);
      await page.getByRole("button", { name: "Keep application" }).click(); await cnt(page.getByTestId("remove-application-dialog"), 0);
    }
    expect(await appCount(EXA.id)).toBe(1); expect(await leadCount(EX)).toBe(1);
  });

  it("counsellor requests deletion of the student: nothing is deleted, the request is pending and can be withdrawn", async () => {
    await rowFor(R2.lead_code).getByTestId(`remove-${R2.application.id}`).click(); const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    await page.getByRole("radio", { name: /Delete application and student lead/ }).check();
    await has(dlg, "Nothing is deleted yet"); await dlg.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Request deletion" }).click();
    await vis(page.getByTestId("lead-deletion-requests")); await has(page.getByTestId("lead-deletion-requests"), R2.lead_code);
    expect(await appCount(R2.application.id)).toBe(1); expect(await leadCount(R2.lead_id)).toBe(1);
    expect(await n(`select count(*)::int n from public.lead_deletion_requests where status='PENDING'`)).toBe(1);
    await page.screenshot({ path: `${SHOTS}/lead-deletion-pending.png` });
  });

  it("administrator is notified and sees the request; the counsellor cannot approve it; rejecting keeps both", async () => {
    await expect(asU(ana, "select public.crm_application_lead_request_decide((select id from public.lead_deletion_requests limit 1), true, null)")).rejects.toThrow(/Administrator|permission/i);
    await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle", timeout: 120_000 });
    const panel = page.getByTestId("lead-deletion-requests"); await vis(panel); await has(panel, R2.lead_code); await has(panel, "Ana");
    await panel.getByRole("button", { name: "Review" }).click(); const d = page.getByTestId("ldr-dialog"); await vis(d);
    await d.getByRole("textbox").fill("Keep this student"); await d.getByRole("button", { name: "Reject" }).click();
    await cnt(page.getByTestId("lead-deletion-requests"), 0);
    expect(await appCount(R2.application.id)).toBe(1); expect(await leadCount(R2.lead_id)).toBe(1);
    expect(await n(`select count(*)::int n from public.notifications where kind='LEAD_DELETION_REJECTED'`)).toBe(1);
  });

  it("counsellor requests again; the administrator approves: the application and the student disappear everywhere and the numbers are retired", async () => {
    await login(ana, "ana@sru.test");
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 });
    await rowFor(R2.lead_code).getByTestId(`remove-${R2.application.id}`).click(); await vis(page.getByTestId("remove-application-dialog"));
    await page.getByRole("radio", { name: /Delete application and student lead/ }).check(); await page.getByTestId("remove-application-dialog").getByRole("checkbox").check();
    await page.getByRole("button", { name: "Request deletion" }).click(); await vis(page.getByTestId("lead-deletion-requests"));
    const leadsBefore = await n(`select count(*)::int n from public.leads where deleted_at is null`);
    await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle", timeout: 120_000 });
    const panel = page.getByTestId("lead-deletion-requests"); await vis(panel);
    await panel.getByRole("button", { name: "Review" }).click(); await page.getByTestId("ldr-dialog").getByRole("button", { name: "Approve and delete" }).click();
    await cnt(page.getByTestId("lead-deletion-requests"), 0); await cnt(rowFor(R2.lead_code), 0);
    expect(await appCount(R2.application.id)).toBe(0); expect(await leadCount(R2.lead_id)).toBe(0);
    expect(await n(`select count(*)::int n from public.leads where deleted_at is null`)).toBe(leadsBefore - 1);
    expect((await adm("select lead_deleted, lead_code from public.application_deletions where application_id=$1", [R2.application.id]))[0]).toEqual({ lead_deleted: true, lead_code: R2.lead_code });
    await login(ana, "ana@sru.test");
    await page.goto(base + "/counsellor/leads", { waitUntil: "networkidle", timeout: 120_000 }); await vis(page.locator("body"));
    expect((await page.locator("body").innerText()).includes(R2.lead_code)).toBe(false);
    const fresh = await register(ana); expect(fresh.lead_code).not.toBe(R2.lead_code); expect(fresh.application.reference_number).not.toBe(R2.application.reference_number);
  });

  it("administrator deletes a registered student with the draft directly, with no approval step; protected students keep both", async () => {
    await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle", timeout: 120_000 });
    await rowFor(R4.lead_code).getByTestId(`remove-${R4.application.id}`).click(); const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    await page.getByRole("radio", { name: /Delete application and student lead/ }).check(); await has(dlg, "permanently deleted");
    expect(await page.getByText("needs administrator approval").count()).toBe(0);
    await page.screenshot({ path: `${SHOTS}/lead-deletion-admin-dialog.png` });
    await dlg.getByRole("checkbox").check(); await page.getByRole("button", { name: "Delete application and student" }).click();
    await cnt(rowFor(R4.lead_code), 0); expect(await leadCount(R4.lead_id)).toBe(0); expect(await appCount(R4.application.id)).toBe(0);
    await rowFor(R3.lead_code).getByTestId(`remove-${R3.application.id}`).click(); await vis(page.getByTestId("removal-scope"));
    expect(await page.getByRole("radio", { name: /student lead/ }).isDisabled()).toBe(true); await has(page.getByTestId("removal-scope"), "calls are recorded");
    await page.getByRole("button", { name: "Keep application" }).click();
    expect(await leadCount(R3.lead_id)).toBe(1);
  });

  it("dashboards, sidebar and application counts reflect the deletion; no horizontal overflow on a phone", async () => {
    const st = (await asU(admin, "select public.crm_application_stats('PRODUCTION') r"))[0].r; expect(st.deletion_requests_pending).toBe(0);
    await page.goto(base + "/admin/dashboard", { waitUntil: "networkidle", timeout: 120_000 }); await vis(page.getByRole("heading", { name: /Dashboard/ }).first());
    await login(ana, "ana@sru.test"); await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 }); expect(await overflow()).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1366, height: 768 });
  });
});
