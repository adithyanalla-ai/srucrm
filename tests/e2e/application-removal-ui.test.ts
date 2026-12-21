import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createUser, freePort, startDb, type TestDb } from "../db/harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "../db/postgrest";

/**
 * Real-browser workflow test for application deletion, cancellation, protected records and the Lead ID column: the actual Next.js app (dev server), real Chromium, a real PostgREST over the migrated
 * database, and a tiny stand-in for Supabase Auth. Runs only with E2E=1 (it starts a Next.js dev server, so it is slow):
 *   E2E=1 npx vitest run tests/e2e/application-removal-ui.test.ts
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
const mkLead = async (to: string, stage?: string[]) => {
  const r = (await asU(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: `Removal Student ${++seq}`, mobile: `9${String(830000000 + seq).padStart(9, "0")}`, programme: "B.Tech" }), to]))[0].r;
  for (const s of stage ?? []) await asU(admin, "select public.crm_update_lead(p_lead_id => $1, p_stage => $2::public.lead_stage) r", [r.lead_id, s]);
  return r.lead_id as string;
};
const mkApp = async (u: string, lead: string, method = "ONLINE") => (await asU(u, "select public.crm_application_create($1,$2,'{}'::jsonb) r", [lead, method]))[0].r as { id: string; reference_number: string };
const submit = async (u: string, id: string) => { await asU(u, "select public.crm_application_save($1,$2::jsonb,100) r", [id, JSON.stringify({ full_name: "A", mobile: "9876543210", programme_applied: "B.Tech", declaration_confirmed: true })]); await asU(u, "select public.crm_application_submit($1,100) r", [id]); };
const stageOf = async (lead: string) => (await adm("select stage from public.leads where id=$1", [lead]))[0].stage as string;
const code = async (lead: string) => (await adm("select lead_code from public.leads where id=$1", [lead]))[0].lead_code as string;
const overflow = () => page.evaluate(() => ({ doc: document.documentElement.scrollWidth - window.innerWidth, tbl: (document.querySelector('[data-testid="applications-table"]') as HTMLElement | null) ? (() => { const e = document.querySelector('[data-testid="applications-table"]') as HTMLElement; return e.scrollWidth - e.clientWidth; })() : 0 }));
const rowFor = (c: string) => page.locator('[data-testid="application-row"]', { hasText: c });
const has = (l: any, t: string, _o?: unknown) => expect.poll(() => l.innerText(), { timeout: 30_000 }).toContain(t);
const same = (l: any, t: string) => expect.poll(() => l.innerText(), { timeout: 30_000 }).toBe(t);
const cnt = (l: any, c: number) => expect.poll(() => l.count(), { timeout: 30_000 }).toBe(c);
let A: any, B: any, C: any, D: any, E: any, la = "", lb = "", lc = "", ld = "", le = "";

describe.skipIf(!RUN)("Application deletion, cancellation and the Lead ID column (real browser)", () => {
  it("seeds drafts, a submitted application, a paid one and another counsellor's draft with real workflow history", async () => {
    la = await mkLead(ana, ["CONTACTED", "INTERESTED"]); A = await mkApp(ana, la);
    await asU(ana, "select public.crm_application_register_document($1,'PHOTO',$2,'photo.jpg','image/jpeg',1000)", [A.id, `${A.id}/photo/x.jpg`]);
    lb = await mkLead(ana, ["CONTACTED", "QUALIFIED"]); B = await mkApp(ana, lb); await submit(ana, B.id);
    lc = await mkLead(ana); C = await mkApp(ana, lc); await adm("update public.applications set fee_status='PENDING' where id=$1", [C.id]);
    ld = await mkLead(ben); D = await mkApp(ben, ld);
    le = await mkLead(ana, ["CONTACTED"]); E = await mkApp(ana, le);
    expect(await stageOf(la)).toBe("APPLICATION_STARTED"); expect(await stageOf(lb)).toBe("APPLICATION_SUBMITTED");
  });

  it("administrator: a clearly visible Lead ID column, application number as the secondary reference, no horizontal overflow, no raw-URL tooltips", async () => {
    await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/applications", { waitUntil: "networkidle", timeout: 120_000 });
    await vis(page.locator('[data-testid="applications-table"]'));
    await has(page.locator('[data-testid="applications-table"] thead'), "LEAD ID");
    const row = rowFor(await code(la)); await vis(row);
    await same(row.locator('[data-testid="lead-id"]'), await code(la)); await has(row, A.reference_number);
    const o = await overflow(); expect(o.doc).toBeLessThanOrEqual(0); expect(o.tbl).toBeLessThanOrEqual(0);
    expect(await page.locator('[data-testid="applications-table"] [title^="http"], [data-testid="applications-table"] a[title]').count()).toBe(0);
    // search by Lead ID and by application number
    const q = page.getByLabel(/Search applications/); await q.fill(await code(lb)); await cnt(page.locator('[data-testid="application-row"]'), 1); await has(page.locator('[data-testid="application-row"]'), B.reference_number);
    await q.fill(C.reference_number); await cnt(page.locator('[data-testid="application-row"]'), 1); await has(page.locator('[data-testid="application-row"]'), await code(lc));
    await q.fill(""); await page.screenshot({ path: `${SHOTS}/applications-lead-id.png` });
  });

  it("administrator deletes a counsellor-created draft through the confirmation dialog; the student lead and its real stage survive", async () => {
    const c = await code(la);
    await rowFor(c).getByTestId(`remove-${A.id}`).click();
    const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    for (const t of [c, A.reference_number, "Removal Student", "Draft", "Ana", "1 file"]) await has(dlg, t);
    await has(dlg, "NOT affected");
    const go = page.getByRole("button", { name: "Delete application", exact: true }); expect(await go.isDisabled()).toBe(true);        // needs the explicit confirmation
    await page.screenshot({ path: `${SHOTS}/delete-dialog.png` });
    await dlg.getByRole("checkbox").check(); expect(await go.isDisabled()).toBe(false);
    await dlg.getByRole("textbox").fill("Started by mistake"); await go.click();
    await cnt(rowFor(c), 0);
    expect(await n(`select count(*)::int n from public.applications where id='${A.id}'`)).toBe(0);
    expect(await stageOf(la)).toBe("INTERESTED"); expect(await code(la)).toBe(c);
    expect(await n(`select count(*)::int n from public.leads where id='${la}' and deleted_at is null`)).toBe(1);
    const reg = (await adm("select reason, deleted_by from public.application_deletions where application_id=$1", [A.id]))[0]; expect(reg).toEqual({ reason: "Started by mistake", deleted_by: admin });
    expect(await n(`select count(*)::int n from public.storage_cleanup_queue where application_ref='${A.reference_number}'`)).toBe(1);       // file removal is queued even though the test has no storage service
  });

  it("administrator cancels a submitted application: reason is mandatory, the record stays, the stage returns to Qualified", async () => {
    const c = await code(lb);
    await rowFor(c).getByTestId(`remove-${B.id}`).click(); const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    await has(dlg, "Cancel application"); await dlg.getByRole("checkbox").check();
    const go = page.getByRole("button", { name: "Cancel application", exact: true }).last(); expect(await go.isDisabled()).toBe(true);        // no reason yet
    await dlg.getByRole("textbox").fill("too short"); expect(await go.isDisabled()).toBe(true);
    await dlg.getByRole("textbox").fill("Student withdrew; confirmed by phone"); expect(await go.isDisabled()).toBe(false); await go.click();
    await has(rowFor(c), "Cancelled", { timeout: 30_000 });
    expect((await adm("select app_status, cancellation_reason from public.applications where id=$1", [B.id]))[0]).toEqual({ app_status: "WITHDRAWN", cancellation_reason: "Student withdrew; confirmed by phone" });
    expect(await stageOf(lb)).toBe("QUALIFIED");
    expect(await rowFor(c).getByTestId(`remove-${B.id}`).count()).toBe(0);                                                                   // nothing more to remove
  });

  it("an application with a payment is protected: the dialog explains why and offers no destructive button", async () => {
    await rowFor(await code(lc)).getByTestId(`remove-${C.id}`).click(); const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    await has(dlg, "protected"); await has(dlg, "payment");
    expect(await page.getByRole("button", { name: "Delete application", exact: true }).count()).toBe(0);
    await page.screenshot({ path: `${SHOTS}/protected-dialog.png` });
    await dlg.getByRole("button", { name: "Close" }).first().click();
    expect(await n(`select count(*)::int n from public.applications where id='${C.id}'`)).toBe(1);
  });

  it("application statistics and the dashboard follow the changes without reloading the page", async () => {
    const st = (await asU(admin, "select public.crm_application_stats('PRODUCTION') r"))[0].r; expect(st.cancelled).toBeGreaterThanOrEqual(1);
    const dr = await page.getByText("Drafts", { exact: true }).locator("xpath=following-sibling::dd").first().innerText(); expect(Number(dr.replace(/,/g, ""))).toBe(st.drafts);
    await page.goto(base + "/admin/dashboard", { waitUntil: "networkidle", timeout: 120_000 }); await vis(page.getByRole("heading", { name: /Dashboard/ }).first());
  });

  it("counsellor: sees the same Lead IDs, deletes their own draft, cannot remove a submitted/paid/foreign application", async () => {
    await login(ana, "ana@sru.test");
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 }); await vis(page.locator('[data-testid="applications-table"]'));
    for (const l of [lb, lc, le]) await has(rowFor(await code(l)), await code(l));
    expect(await rowFor(await code(ld)).count()).toBe(0);                                                                                       // Ben's lead is invisible
    expect(await rowFor(await code(lb)).getByTestId(`remove-${B.id}`).count()).toBe(0);                                                         // cancelled: nothing to do
    const c = await code(le); await rowFor(c).getByTestId(`remove-${E.id}`).click(); const dlg = page.getByTestId("remove-application-dialog"); await vis(dlg);
    await dlg.getByRole("checkbox").check(); await page.getByRole("button", { name: "Delete application", exact: true }).click();
    await cnt(rowFor(c), 0);
    expect(await stageOf(le)).toBe("CONTACTED"); expect(await n(`select count(*)::int n from public.leads where id='${le}'`)).toBe(1);
    // the database refuses the same operation outside the UI
    await expect(asU(ana, "select public.crm_application_delete($1,null,$2)", [D.id, D.reference_number])).rejects.toThrow(/not found or access denied/);
    await expect(asU(ana, "select public.crm_application_delete($1,null,$2)", [C.id, C.reference_number])).rejects.toThrow(/protected/);
    expect(await n(`select count(*)::int n from public.applications where id in ('${D.id}','${C.id}')`)).toBe(2);
  });

  it("mobile layout: cards instead of a table, Lead ID visible, no horizontal overflow", async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 });
    const card = page.locator('[data-testid="application-card"]').first(); await vis(card); await has(card.locator('[data-testid="lead-id"]'), "SRU27-");
    expect((await overflow()).doc).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `${SHOTS}/applications-mobile.png` });
    await page.setViewportSize({ width: 1024, height: 768 }); await page.goto(base + "/counsellor/applications", { waitUntil: "networkidle", timeout: 120_000 });
    await vis(page.locator('[data-testid="application-card"]').first()); expect((await overflow()).doc).toBeLessThanOrEqual(0);      // tablet: card grid, still no horizontal scroll
    await page.setViewportSize({ width: 1366, height: 768 });
  });
});
