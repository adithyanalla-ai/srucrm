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
    env: { ...process.env, HOME: process.env.HOME ?? "/tmp", NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${proxyPort}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ role: "anon" }), SUPABASE_SERVICE_ROLE_KEY: jwt({ role: "service_role" }), WEBSITE_INGEST_TOKEN: "test-website-token", CRON_SECRET: "test-cron-secret-0123456789abcdef0123456789", NEXT_PUBLIC_APP_URL: base, NEXT_TELEMETRY_DISABLED: "1" } });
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

describe.skipIf(!RUN)("website lead ingestion → CRM (real route, real PostgREST, real database)", () => {
  const TOKEN = { authorization: "Bearer test-website-token", "content-type": "application/json" };
  const sub = (id: string, o: Record<string, unknown> = {}) => ({ source: "website", submission_id: id, enquiry_type: "admission_enquiry", student_name: "Web Student", mobile_number: "+919000011111", email: "web.student@example.test", state: "Chhattisgarh", city_or_district: "Raipur",
    qualification: "Passed Class 12 – Science (PCM)", interested_program: "B.Tech", admission_year: "2027", preferred_language: "English", preferred_call_time: "", previous_percentage: "", consent: true, consent_text_version: "2026-12-v2",
    utm_source: "google", utm_medium: "organic", utm_campaign: "spring-drive", utm_content: "", utm_term: "", page_url: "https://sruraipur.vercel.app/?utm_campaign=spring-drive", referrer: "", submission_timestamp: new Date().toISOString(), ...o });
  const post = (body: unknown, headers: Record<string, string> = TOKEN) => fetch(base + "/api/leads/website", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
  const leads = (name: string) => adm("select id, full_name, mobile, email, stage, acquisition_source, latest_channel, source_detail, campaign_name, assigned_to, consent_given, admission_year, programme, state from public.leads where full_name=$1", [name]);

  it("rejects a wrong or missing token and invalid or empty submissions without writing anything", async () => {
    expect((await post(sub("web-auth-0001"), { ...TOKEN, authorization: "Bearer wrong" })).status).toBe(401);
    expect((await post(sub("web-auth-0001"), { "content-type": "application/json" })).status).toBe(401);
    expect((await post("{nope")).status).toBe(400);
    expect((await post({ submission_id: "web-empty-0001", student_name: "", mobile_number: "", email: "" })).status).toBe(422);
    expect(await n("select count(*)::int n from public.leads where full_name='Web Student'")).toBe(0); expect(await n("select count(*)::int n from public.webhook_events where external_event_id like 'web-auth%'")).toBe(0);
  });

  it("creates ONE Website / New Lead with mapped fields, source detail, enquiry, notification — unassigned when auto-assignment is off", async () => {
    await adm("update public.app_settings set value = jsonb_set(value,'{enabled}','false') where key='auto_assignment'");
    const r = await post(sub("web-new-00001")); const j: any = await r.json(); expect(r.status).toBe(200); expect(j.ok).toBe(true); expect(j.duplicate).toBe(false);
    const L = await leads("Web Student"); expect(L).toHaveLength(1); const l = L[0];
    expect(l).toMatchObject({ stage: "NEW_LEAD", acquisition_source: "WEBSITE", latest_channel: "WEBSITE", source_detail: "SRU Admissions Website", campaign_name: "spring-drive", assigned_to: null, email: "web.student@example.test", state: "Chhattisgarh", admission_year: 2027 });
    expect(l.mobile).toMatch(/9000011111$/); expect(l.consent_given).toBe(true);
    const enq = await adm("select channel, acquisition_source, external_id, utm_source, utm_campaign, page_url, source_detail from public.lead_enquiries where lead_id=$1", [l.id]); expect(enq).toHaveLength(1);
    expect(enq[0]).toMatchObject({ channel: "WEBSITE", external_id: "web-new-00001", utm_source: "google", utm_campaign: "spring-drive", source_detail: "SRU Admissions Website" });
    expect(await n(`select count(*)::int n from public.notifications where lead_id='${l.id}' and kind='NEW_LEAD'`)).toBeGreaterThan(0);
    expect(await n("select count(*)::int n from public.webhook_events where provider='WEBSITE' and external_event_id='web-new-00001' and status='PROCESSED'")).toBe(1);
  });

  it("the new lead shows as Website / New Lead in the administrator All Leads list; a counsellor does not see an unassigned lead", async () => {
    await page.setViewportSize({ width: 1366, height: 768 }); await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/leads", { waitUntil: "networkidle", timeout: 120_000 });
    const row = page.getByRole("row", { name: /Web Student/ }); await vis(row); expect(await row.innerText()).toMatch(/Website/i); expect(await row.innerText()).toMatch(/New Lead/i); await page.screenshot({ path: `${SHOTS}/website-lead-admin.png` });
    await login(ana, "ana@sru.test"); await page.goto(base + "/counsellor/leads", { waitUntil: "networkidle", timeout: 120_000 }); expect(await page.getByText("Web Student").count()).toBe(0);
  });

  it("an identical delivery (duplicate webhook) creates no second lead or enquiry; a retry with only the Idempotency-Key header is also a duplicate", async () => {
    const again: any = await (await post(sub("web-new-00001"))).json(); expect(again.duplicate).toBe(true);
    const { submission_id: _s, ...rest } = sub("web-new-00001"); const viaHeader: any = await (await post(rest, { ...TOKEN, "idempotency-key": "web-new-00001" })).json(); expect(viaHeader.duplicate).toBe(true);
    expect(await n("select count(*)::int n from public.leads where full_name='Web Student'")).toBe(1); expect(await n("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.full_name='Web Student'")).toBe(1);
  });

  it("a genuinely new enquiry from the same student is a repeat enquiry: one lead, two enquiries, original source/assignment/status preserved", async () => {
    await adm("update public.leads set stage='CONTACTED', assigned_to=$1 where full_name='Web Student'", [ana]); const asg0 = await n("select count(*)::int n from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.full_name='Web Student'");
    const j: any = await (await post(sub("web-repeat-0001", { interested_program: "MBA", utm_source: "facebook", utm_medium: "paid-social" }))).json(); expect(j.ok).toBe(true); expect(j.matched).toBe(true);
    const L = await leads("Web Student"); expect(L).toHaveLength(1); expect(L[0]).toMatchObject({ stage: "CONTACTED", assigned_to: ana, acquisition_source: "WEBSITE" });
    expect(await n("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.full_name='Web Student'")).toBe(2);
    expect(await n("select count(*)::int n from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.full_name='Web Student'")).toBe(asg0);   // never reassigned by a repeat enquiry
  });

  it("a shared family mobile with a different student name is NOT merged", async () => {
    const j: any = await (await post(sub("web-family-001", { student_name: "Priya Different", email: "" }))).json(); expect(j.ok).toBe(true);
    expect(await leads("Priya Different")).toHaveLength(1); expect(await leads("Web Student")).toHaveLength(1);
    expect((await leads("Priya Different"))[0].id).not.toBe((await leads("Web Student"))[0].id);
  });

  it("auto-assignment ON distributes to an active, available counsellor regardless of daily capacity", async () => {
    await adm("update public.user_profiles set daily_capacity=0 where id=$1", [ana]);
    await adm("update public.app_settings set value = jsonb_set(value,'{enabled}','true') where key='auto_assignment'");
    const j: any = await (await post(sub("web-auto-0001", { student_name: "Auto Student", mobile_number: "+919000022222", email: "auto@example.test" }))).json(); expect(j.ok).toBe(true);
    expect((await leads("Auto Student"))[0].assigned_to).toBe(ana);
    expect(await n("select count(*)::int n from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.full_name='Auto Student'")).toBe(1);
    await login(ana, "ana@sru.test"); await page.goto(base + "/counsellor/leads", { waitUntil: "networkidle", timeout: 120_000 }); await vis(page.getByText("Auto Student").first());
    await adm("update public.app_settings set value = jsonb_set(value,'{enabled}','false') where key='auto_assignment'");
  });

  it("a failed event stays durably stored, the retry job recovers it exactly once, and a second retry run creates nothing new", async () => {
    const payload = sub("web-retry-0001", { student_name: "Retry Student", mobile_number: "+919000033333", email: "retry@example.test" });
    await adm("insert into public.webhook_events (provider, external_event_id, event_type, payload, status, attempts, error, next_retry_at, signature_valid) values ('WEBSITE','web-retry-0001','admission_enquiry',$1::jsonb,'FAILED',1,'temporary database outage', now() - interval '1 minute', null)", [JSON.stringify(payload)]);
    const run = async () => (await fetch(base + "/api/cron/webhook-retries", { method: "POST", headers: { authorization: "Bearer test-cron-secret-0123456789abcdef0123456789" } }));
    expect((await run()).status).toBe(200); expect(await leads("Retry Student")).toHaveLength(1);
    expect((await adm("select status from public.webhook_events where external_event_id='web-retry-0001'"))[0].status).toBe("PROCESSED");
    expect((await run()).status).toBe(200); expect(await leads("Retry Student")).toHaveLength(1);
    expect(await n("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.full_name='Retry Student'")).toBe(1);
  });

  it("outbox recovery: enqueued through PostgREST as anon while the CRM app is 'down', ingested once by the retry job with consent preserved; a later direct delivery or replay creates nothing new", async () => {
    await adm("create schema if not exists vault"); await adm("create table if not exists vault.secrets_store (name text, decrypted_secret text, created_at timestamptz default now(), updated_at timestamptz default now())");
    await adm("create or replace view vault.decrypted_secrets as select * from vault.secrets_store"); await adm("delete from vault.secrets_store where name='website_outbox_secret'"); await adm("insert into vault.secrets_store(name, decrypted_secret) values ('website_outbox_secret','e2e-outbox-secret-0123456789abcdef')");
    const rpc = (secret: string, id: string, p: object) => fetch(`${rest.url}/rpc/crm_website_outbox_enqueue`, { method: "POST", headers: { "content-type": "application/json", apikey: jwt({ role: "anon" }), authorization: `Bearer ${jwt({ role: "anon" })}` }, body: JSON.stringify({ p_secret: secret, p_event_id: id, p_event_type: "admission_enquiry", p_payload: p }) });
    const body = sub("web-outbox-001", { student_name: "Outbox Student", mobile_number: "+919000044444", email: "outbox@example.test", consent_text: "I agree to be contacted about admissions.", consent_text_version: "2026-12-v2" });
    expect((await rpc("wrong-secret-wrong-secret-wrong", "web-outbox-001", body)).status).toBeGreaterThanOrEqual(400); expect(await leads("Outbox Student")).toHaveLength(0);
    expect(await (await rpc("e2e-outbox-secret-0123456789abcdef", "web-outbox-001", body)).json()).toBe("queued"); expect(await (await rpc("e2e-outbox-secret-0123456789abcdef", "web-outbox-001", body)).json()).toBe("exists");
    expect(await leads("Outbox Student")).toHaveLength(0);                                   // nothing is a lead until the retry job delivers it
    const run = () => fetch(base + "/api/cron/webhook-retries", { method: "POST", headers: { authorization: "Bearer test-cron-secret-0123456789abcdef0123456789" } });
    expect((await run()).status).toBe(200); const L = await leads("Outbox Student"); expect(L).toHaveLength(1);
    expect(L[0]).toMatchObject({ stage: "NEW_LEAD", acquisition_source: "WEBSITE", consent_given: true, source_detail: "SRU Admissions Website" });
    expect((await adm("select consent_text, consent_version, given from public.consent_records where lead_id=$1", [L[0].id]))[0]).toMatchObject({ consent_text: "I agree to be contacted about admissions.", consent_version: "2026-12-v2", given: true });
    expect((await adm("select status from public.webhook_events where external_event_id='web-outbox-001'"))[0].status).toBe("PROCESSED");
    expect((await (await post(body)).json() as any).duplicate).toBe(true);                    // the CRM app comes back and the website retries the same submission
    expect((await run()).status).toBe(200);
    expect(await leads("Outbox Student")).toHaveLength(1); expect(await n("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.full_name='Outbox Student'")).toBe(1);
  });

  it("test/production separation: website leads are production data (not synthetic) so they appear in production scope only", async () => {
    expect(await n("select count(*)::int n from public.leads where full_name in ('Web Student','Auto Student','Retry Student','Outbox Student') and is_synthetic")).toBe(0);
  });
});

describe.skipIf(!RUN)("Manage Imports toolbar is fully responsive", () => {
  for (const w of [1920, 1366, 1024, 768, 390]) {
    it(`no clipping or overflow at ${w}px; every filter is visible and readable`, async () => {
      await page.setViewportSize({ width: w, height: 900 }); await login(admin, "admin.one@sru.test");
      await page.goto(base + "/admin/dashboard", { waitUntil: "networkidle", timeout: 120_000 });
      await page.getByRole("button", { name: /Manage Imports/ }).first().click(); const drawer = page.getByRole("dialog", { name: /Manage Imports/ }); await vis(drawer);
      if (w < 640) await drawer.getByRole("button", { name: /^Filters/ }).click();
      const bar = drawer.getByRole("search"); await vis(bar.getByLabel("Data scope")); await vis(bar.getByLabel("Uploaded to"));
      await page.waitForTimeout(800); const d = (await drawer.boundingBox())!;      // after the slide-in animation
      for (const label of ["Search by file name or batch", "Data scope", "Source", "Campaign", "Uploaded from", "Uploaded to"]) {
        const b = (await bar.getByLabel(label).boundingBox())!; expect(b.x, label).toBeGreaterThanOrEqual(d.x - 0.5); expect(b.x + b.width, label).toBeLessThanOrEqual(d.x + d.width + 0.5); expect(b.width, label).toBeGreaterThan(120);
      }
      const scope = bar.getByLabel("Data scope"); expect(await scope.evaluate((el: HTMLSelectElement) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);      // "Test + production" is not truncated
      expect(await scope.evaluate((el: HTMLSelectElement) => el.options[el.selectedIndex].text)).toBe("Test + production");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(await drawer.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await bar.getByLabel("Search by file name or batch").fill("zzz-nothing"); await vis(bar.getByRole("button", { name: "Reset filters" })); await bar.getByRole("button", { name: "Reset filters" }).click();
      expect(await bar.getByLabel("Search by file name or batch").inputValue()).toBe("");
      await page.screenshot({ path: `${SHOTS}/manage-imports-${w}.png` });
    });
  }
});
