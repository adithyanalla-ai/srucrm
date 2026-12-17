import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createUser, freePort, startDb, type TestDb } from "../db/harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "../db/postgrest";

/**
 * Real-browser workflow test for the application module: the actual Next.js app (dev server), real Chromium, a real PostgREST over the migrated
 * database, and a tiny stand-in for Supabase Auth. Runs only with E2E=1 (it starts a Next.js dev server, so it is slow):
 *   E2E=1 npx vitest run tests/e2e/applications-ui.test.ts
 * Screenshots go to $SHOTS (default /tmp/shots).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Browser = any; type BrowserContext = any; type Page = any;
const chromium = createRequire(import.meta.url)("playwright").chromium;
const vis = (l: any) => l.waitFor({ state: "visible", timeout: 30_000 });
const RUN = process.env.E2E === "1" && hasPostgrest;
const SHOTS = process.env.SHOTS ?? "/tmp/shots";
let db: TestDb, rest: Rest, proxy: http.Server, next: ChildProcess, browser: Browser, ctx: BrowserContext, page: Page, base = "", admin = "", ana = "", proxyPort = 0;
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
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN"); ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 });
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
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp", NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${proxyPort}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: "anon" }), NEXT_TELEMETRY_DISABLED: "1" } });
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + "/login", { signal: AbortSignal.timeout(20000) }); if (r.status < 500) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 1000)); }
  browser = await chromium.launch(); ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true }); page = await ctx.newPage();
}, 400_000);
afterAll(async () => { await browser?.close(); next?.kill("SIGTERM"); proxy?.close(); await rest?.stop(); await db?.stop(); });

describe.skipIf(!RUN)("applications UI (real browser)", () => {
  it("empty CRM: compact dashboard, correct empty state, and a method-first popup with no student search", async () => {
    await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle", timeout: 120_000 });
    await vis(page.getByText("No applications yet")); await vis(page.getByText("Create an online application or upload a completed offline application to get started."));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const sumBox = await page.getByLabel("Application summary").boundingBox(); expect(sumBox!.height).toBeLessThan(150);
    // Branding: CRM by Eject Solutions chrome, original logo proportions, university workspace kept.
    expect(await page.title()).toContain("CRM");
    const logo = page.locator("aside [role=img][aria-label='CRM by Eject Solutions'] img").first(); await vis(logo);
    const lb = (await logo.boundingBox())!; expect(Math.abs(lb.width / lb.height - 180 / 87)).toBeLessThan(0.05);
    const lock = (await page.locator("aside [role=img][aria-label='CRM by Eject Solutions']").boundingBox())!; expect(lock.height).toBeLessThan(40); expect(lock.width).toBeGreaterThan(lb.width);   // one compact horizontal row await vis(page.locator("aside").getByText("Shri Rawatpura Sarkar University"));
    expect(await page.locator("aside").getByText("SRU Admissions CRM").count()).toBe(0);
    await page.screenshot({ path: `${SHOTS}/dashboard-desktop.png` });
    await page.getByRole("button", { name: /^Create application/ }).first().click();
    const dlg = page.getByRole("dialog"); await vis(dlg.getByText("Create admission application")); await vis(dlg.getByText("Choose how you want to complete the application."));
    await vis(dlg.getByText("Fill online")); await vis(dlg.getByText("Fill offline"));
    await vis(dlg.getByRole("button", { name: "Continue online" })); await vis(dlg.getByRole("button", { name: "Download form" }));
    expect(await dlg.getByPlaceholder(/Search by name/).count()).toBe(0);
    const a = await dlg.getByRole("button", { name: "Continue online" }).boundingBox(), b = await dlg.getByRole("button", { name: "Download form" }).boundingBox(); expect(Math.abs(a!.y - b!.y)).toBeLessThan(4); expect(b!.x).toBeGreaterThan(a!.x + 100);   // side by side
    const dbox = await dlg.boundingBox(); expect(dbox!.width).toBeGreaterThanOrEqual(680); expect(dbox!.width).toBeLessThanOrEqual(800);
    await page.screenshot({ path: `${SHOTS}/popup-desktop.png` });
  });

  it("Download form downloads the blank PDF with no student and no database record", async () => {
    const before = [await n("select count(*)::int n from public.leads"), await n("select count(*)::int n from public.applications"), await n("select count(*)::int n from public.application_history")];
    const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("dialog").getByRole("button", { name: "Download form" }).click()]);
    expect(dl.suggestedFilename()).toMatch(/\.pdf$/i); const p = await dl.path(); const fs = await import("node:fs"); expect(fs.readFileSync(p!).subarray(0, 5).toString()).toBe("%PDF-");
    await vis(page.getByRole("dialog").getByText("The blank application form was downloaded"));
    await page.screenshot({ path: `${SHOTS}/popup-downloaded.png` });
    expect([await n("select count(*)::int n from public.leads"), await n("select count(*)::int n from public.applications"), await n("select count(*)::int n from public.application_history")]).toEqual(before);
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
  });

  it("Continue online → New student opens the form; leaving unsaved creates nothing; the first draft save registers student + application together", async () => {
    await page.getByRole("button", { name: /^Create application/ }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Continue online" }).click();
    await vis(page.getByRole("dialog").getByText("Existing student")); await vis(page.getByRole("dialog").getByText("New student"));
    await page.screenshot({ path: `${SHOTS}/popup-who.png` });
    await page.getByRole("dialog").getByRole("button", { name: "Start new application" }).click();
    await page.waitForURL(/\/admin\/applications\/new/); await vis(page.getByText("New admission application"));
    expect(await n("select count(*)::int n from public.leads")).toBe(0);
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle" }); expect(await n("select count(*)::int n from public.leads") + await n("select count(*)::int n from public.applications")).toBe(0);   // closed unsaved: nothing left behind
    await page.goto(base + "/admin/applications/new", { waitUntil: "networkidle" });
    await page.screenshot({ path: `${SHOTS}/wizard-new.png` });
    await page.getByRole("button", { name: "Save draft" }).click();
    const id = page.getByRole("dialog"); await vis(id.getByText("Start saving this application"));
    await id.getByLabel("Student full name *").fill("Anjali Verma"); await id.getByLabel("Mobile number *").fill("98765 43210"); await page.screenshot({ path: `${SHOTS}/identity.png` });
    await id.getByRole("button", { name: "Save and continue" }).click();
    await page.waitForURL(/\/admin\/applications\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    expect(await n("select count(*)::int n from public.leads")).toBe(1); expect(await n("select count(*)::int n from public.applications where app_status='DRAFT'")).toBe(1);
    await vis(page.getByText(/SRU-APP-2027-\d{6}/).first()); await vis(page.getByRole("heading", { name: "Programme selection" }));
    await page.screenshot({ path: `${SHOTS}/wizard-after-save.png` });
  });

  it("an existing student is found by mobile, prefilled, and a repeat resumes the same draft", async () => {
    await db.as(admin, (c) => c.query("select public.crm_create_manual_lead($1::jsonb,$2)", [JSON.stringify({ full_name: "Rahul Sharma", mobile: "9811100001", programme: "B.Tech", email: "rahul@x.in" }), ana]));
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^Create application/ }).first().click(); await page.getByRole("dialog").getByRole("button", { name: "Continue online" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Search students" }).click(); await page.getByRole("dialog").getByLabel("Search student leads").fill("98111");
    await vis(page.getByRole("dialog").getByText("Rahul Sharma")); await page.screenshot({ path: `${SHOTS}/popup-existing.png` });
    await page.getByRole("dialog").getByRole("button", { name: "Select" }).click(); await page.waitForURL(/\/admin\/applications\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    await vis(page.getByRole("heading", { name: "Programme selection" })); await page.getByRole("button", { name: /STEP 2/ }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => /rahul sharma/i.test((i as HTMLInputElement).value)), null, { timeout: 20_000 }); await page.screenshot({ path: `${SHOTS}/wizard-prefilled-step2.png` });
    const app1 = page.url(); await page.goto(base + "/admin/applications", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^Create application/ }).first().click(); await page.getByRole("dialog").getByRole("button", { name: "Continue online" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Search students" }).click(); await page.getByRole("dialog").getByLabel("Search student leads").fill("Rahul");
    await page.getByRole("dialog").getByRole("button", { name: /^Open SRU-APP/ }).click(); await page.waitForURL(app1); expect(await n("select count(*)::int n from public.applications a join public.leads l on l.id=a.lead_id where l.full_name='Rahul Sharma'")).toBe(1);
  });

  it("autosave shows saving/saved states and a resumed draft restores the choices", async () => {
    const row = (await adm("select a.id, a.form_data from public.applications a join public.leads l on l.id=a.lead_id where l.full_name='Rahul Sharma'"))[0];
    await page.goto(`${base}/admin/applications/${row.id}`, { waitUntil: "networkidle", timeout: 120_000 });
    await page.getByText("Undergraduate", { exact: true }).first().click();
    await page.getByText(/Draft saved/).first().waitFor({ state: "visible", timeout: 20_000 });
    expect((await adm("select form_data from public.applications where id=$1", [row.id]))[0].form_data.programme_level).toBe("UG");
    await page.reload({ waitUntil: "networkidle" }); expect(await page.locator("input[type=radio]:checked").count()).toBeGreaterThan(0);
    await page.screenshot({ path: `${SHOTS}/wizard-resumed.png` });
  });

  it("Upload completed application: opens, offers existing/new student, validates files in the browser", async () => {
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Upload completed application" }).click(); const d = page.getByRole("dialog");
    await vis(d.getByRole("button", { name: "Add new student" })); await d.getByRole("button", { name: "Add new student" }).click();
    await d.getByLabel("Student full name *").fill("Offline Person"); await d.getByLabel("Mobile number *").fill("9811100055");
    expect(await d.getByRole("button", { name: "Record application" }).isDisabled()).toBe(true);      // no file yet
    await d.locator("input[type=file]").first().setInputFiles({ name: "form.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("MZ") });
    await vis(d.getByText("Only PDF, JPG or PNG files are accepted")); expect(await d.getByRole("button", { name: "Record application" }).isDisabled()).toBe(true);
    await d.locator("input[type=file]").first().setInputFiles({ name: "form.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%x") });
    expect(await d.getByRole("button", { name: "Record application" }).isDisabled()).toBe(false); await page.screenshot({ path: `${SHOTS}/upload-completed.png` });
    expect(await n("select count(*)::int n from public.leads where full_name='Offline Person'")).toBe(0);   // nothing is created until Record application
    await page.keyboard.press("Escape");
  });

  it("a lead's own page keeps the student: method first, no second search", async () => {
    const lid = (await db.as(admin, (c) => c.query("select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: "Sneha Rao", mobile: "9811100002", programme: "MBA" }), ana]))).rows[0].r.lead_id as string;
    await page.goto(`${base}/admin/leads/${lid}`, { waitUntil: "networkidle", timeout: 120_000 }); await page.getByRole("tab", { name: "Application" }).click().catch(async () => { await page.getByText("Application", { exact: true }).first().click(); });
    await page.getByRole("button", { name: /Create application/ }).first().click();
    const dlg = page.getByRole("dialog"); await vis(dlg.getByText("Fill online")); await vis(dlg.getByText(/Sneha Rao/)); expect(await dlg.getByPlaceholder(/Search by name/).count()).toBe(0);
    await page.screenshot({ path: `${SHOTS}/popup-from-lead.png` });
    await dlg.getByRole("button", { name: "Download form" }).click().catch(() => undefined);
    await vis(dlg.getByRole("button", { name: /pre-filled PDF/ })); expect(await n("select count(*)::int n from public.applications a join public.leads l on l.id=a.lead_id where l.full_name='Sneha Rao'")).toBe(0);
  });

  it("mobile layout: cards stack, nothing overflows, filters are readable", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle" }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); await page.screenshot({ path: `${SHOTS}/dashboard-mobile.png` });
    await page.getByRole("button", { name: /^Create application/ }).first().click(); const dlg = page.getByRole("dialog");
    const a = await dlg.getByRole("button", { name: "Continue online" }).boundingBox(), b = await dlg.getByRole("button", { name: "Download form" }).boundingBox(); expect(b!.y).toBeGreaterThan(a!.y + 40);
    expect((await dlg.boundingBox())!.width).toBeLessThanOrEqual(390); await page.screenshot({ path: `${SHOTS}/popup-mobile.png` });
    await page.keyboard.press("Escape"); await page.setViewportSize({ width: 1024, height: 768 }); await page.goto(base + "/admin/applications", { waitUntil: "networkidle" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); await page.screenshot({ path: `${SHOTS}/dashboard-1024.png` });
  });

  it("counsellor sees only own applications and can register a new student that becomes theirs", async () => {
    await page.setViewportSize({ width: 1366, height: 768 }); await login(ana, "ana@sru.test");
    await page.goto(base + "/counsellor/applications/new", { waitUntil: "networkidle", timeout: 120_000 });
    await page.getByRole("button", { name: "Save draft" }).click(); const id = page.getByRole("dialog");
    expect(await id.getByText("This student will be assigned to you.").count()).toBe(1); expect(await id.getByLabel("Counsellor").count()).toBe(0);
    await id.getByLabel("Student full name *").fill("Counsellor Student"); await id.getByLabel("Mobile number *").fill("9811100077"); await id.getByRole("button", { name: "Save and continue" }).click();
    await page.waitForURL(/\/counsellor\/applications\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    expect((await adm("select assigned_to from public.leads where full_name='Counsellor Student'"))[0].assigned_to).toBe(ana);
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle" }); await page.screenshot({ path: `${SHOTS}/counsellor-list.png` });
  });
});
