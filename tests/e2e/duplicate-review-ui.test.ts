import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { createUser, freePort, startDb, type TestDb } from "../db/harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "../db/postgrest";

/**
 * Real-browser workflow test for Duplicate Review, the integrations monitor and navigation cards: the actual Next.js app (dev server), real Chromium, a real PostgREST over the migrated
 * database, and a tiny stand-in for Supabase Auth. Runs only with E2E=1 (it starts a Next.js dev server, so it is slow):
 *   E2E=1 npx vitest run tests/e2e/duplicate-review-ui.test.ts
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


const ingest = async (p: Record<string, unknown>) => (await adm("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "WEBSITE", enquiry_type: "admission_enquiry", state: "Chhattisgarh", programme: "B.Tech", admission_year: 2027, consent: true, consent_version: "2026-12-v3", ...p })]))[0].r as any;
const badge = async () => { const t = await page.locator("aside").getByRole("link", { name: /Duplicate Review/ }).first().innerText(); const m = t.match(/(\d+)/); return m ? Number(m[1]) : 0; };
let shared: any, high: any, locked: any;

describe.skipIf(!RUN)("Duplicate Review, monitoring and navigation (real browser)", () => {
  it("seeds every duplicate class through the real ingestion core", async () => {
    await ingest({ external_id: "e2e-1", full_name: "Child One", mobile: "+919840000001", email: "c1@example.com" });
    shared = await ingest({ external_id: "e2e-2", full_name: "Different Sibling", mobile: "+919840000001", email: "c2@example.com" });
    await ingest({ external_id: "e2e-3", full_name: "Rohit Sharma", mobile: "+919840000002", email: "rohit@example.com" });
    high = await ingest({ external_id: "e2e-4", full_name: "Rohit Sharna", mobile: "+919840000002", email: "rohit@example.com" });
    const r = await ingest({ external_id: "e2e-5", full_name: "Repeat Student", mobile: "+919840000003", email: "rs@example.com" });
    const again = await ingest({ external_id: "e2e-6", full_name: "Repeat Student", mobile: "+919840000003", email: "rs@example.com", enquiry_type: "scholarship_enquiry" });
    expect(again).toMatchObject({ is_new: false, lead_id: r.lead_id, enquiry_kind: "REPEAT" });
    const a = await ingest({ external_id: "e2e-7", full_name: "Locked Alpha", mobile: "+919840000004", email: "la@example.com" });
    locked = await ingest({ external_id: "e2e-8", full_name: "Locked Bravo", mobile: "+919840000004", email: "lb@example.com" });
    await adm("insert into public.applications (lead_id, fee_status) values ($1,'VERIFIED'), ($2,'PENDING')", [a.lead_id, locked.lead_id]);
    expect(await n("select count(*)::int n from public.duplicate_candidates where status='OPEN'")).toBe(3);
  });

  it("dashboard cards are keyboard-operable links that never show a raw URL; Needs review equals the sidebar badge", async () => {
    await login(admin, "admin.one@sru.test");
    await page.goto(base + "/admin/dashboard", { waitUntil: "networkidle", timeout: 120_000 });
    const cards = page.locator("main [role=link]"); await vis(cards.first());
    expect(await page.locator("main a[href]").filter({ has: page.locator("p.text-2xl") }).count()).toBe(0);                  // no anchor around any KPI card
    expect(await page.locator("main [role=link][title]").count()).toBe(0);                                                  // no title/tooltip attribute at all
    const needs = page.locator("main [role=link]").filter({ hasText: "Needs review" }).first(); await vis(needs);
    expect(Number((await needs.innerText()).match(/\n(\d+)\n/)?.[1] ?? NaN)).toBe(3); expect(await badge()).toBe(3);
    await needs.focus(); await page.keyboard.press("Enter"); await page.waitForURL(/\/admin\/leads\/duplicates/);
    await vis(page.getByRole("heading", { name: "Duplicate Review" }));
    await page.goto(base + "/admin/dashboard", { waitUntil: "networkidle" });
    await page.locator("aside").getByRole("link", { name: /Duplicate Review/ }).first().click(); await page.waitForURL(/duplicates/);          // sidebar navigation by mouse
  });

  it("tabs show live counts; the pending list holds the three items; repeat history shows the genuine repeat", async () => {
    await vis(page.getByRole("tab", { name: /Pending review/ }));
    expect(await page.getByTestId("dup-count-pending").innerText()).toBe("3"); expect(await page.getByTestId("dup-count-high").innerText()).toBe("1");
    expect(await page.getByTestId("dup-count-repeat").innerText()).toBe("1"); expect(await page.getByTestId("dup-count-resolved").innerText()).toBe("0");
    await page.getByRole("tab", { name: /Repeat enquiry history/ }).click(); await vis(page.getByText("Repeat Student")); await vis(page.getByText("Repeat enquiry").first());
    await page.getByRole("tab", { name: /High-confidence/ }).click(); await vis(page.getByText("Rohit Sharna"));
    await page.getByRole("tab", { name: /Pending review/ }).click(); await vis(page.getByText("Different Sibling"));
    await page.screenshot({ path: `${SHOTS}/duplicates-pending.png` });
  });

  it("keep as separate: side-by-side comparison, audited, leaves the queue; badge and counts update", async () => {
    await page.locator("div").filter({ hasText: "Different Sibling" }).getByRole("button", { name: "Review" }).last().click();
    const d = page.getByRole("dialog"); await vis(d.getByText("Compare records"));
    for (const t of ["Child One", "Different Sibling", "Shared contact", "Mobile", "Alternate mobile", "Counsellor", "First enquiry", "Latest enquiry", "Consent", "Application"]) await vis(d.getByText(t, { exact: false }).first());
    await page.screenshot({ path: `${SHOTS}/duplicates-compare.png` });
    await d.getByLabel("Review note").fill("Siblings sharing a parent phone");
    await d.getByRole("button", { name: "Keep as separate" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 30_000 });
    expect(await n("select count(*)::int n from public.duplicate_candidates where status='KEPT_SEPARATE'")).toBe(1);
    expect(await n("select count(*)::int n from public.duplicate_review_events where action='KEPT_SEPARATE'")).toBe(1);
    await page.waitForFunction(() => document.querySelector('[data-testid="dup-count-pending"]')?.textContent === "2");
    expect(await badge()).toBe(2);
    await page.getByRole("tab", { name: /Confirmed separate/ }).click(); await vis(page.getByText("Different Sibling")); await vis(page.getByText("Kept separate").first());
  });

  it("merge needs an explicit confirmation, then preserves history and archives (never deletes) the other record", async () => {
    await page.getByRole("tab", { name: /Pending review/ }).click();
    await page.locator("div").filter({ hasText: "Rohit Sharna" }).getByRole("button", { name: "Review" }).last().click();
    const d = page.getByRole("dialog"); await vis(d.getByText("High-confidence match"));
    await d.getByRole("button", { name: "Merge", exact: true }).click();
    await vis(d.getByText("Merge these records into one student?")); await vis(d.getByText(/archived \(not deleted\)/));
    expect(await n("select count(*)::int n from public.leads where deleted_at is not null")).toBe(0);                        // nothing happened yet
    await d.getByRole("button", { name: "Back" }).click(); await d.getByRole("button", { name: "Merge", exact: true }).click();
    await d.getByRole("button", { name: "Confirm merge" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached", timeout: 30_000 });
    expect(await n("select count(*)::int n from public.leads where deleted_at is not null and merged_into is not null")).toBe(1);
    expect(await n("select count(*)::int n from public.duplicate_candidates where status='MERGED'")).toBe(1);
    expect(await n("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.mobile='+919840000002'")).toBe(2);   // both enquiries now on the survivor
    await page.waitForFunction(() => document.querySelector('[data-testid="dup-count-pending"]')?.textContent === "1");
    expect(await badge()).toBe(1);
    await page.getByRole("tab", { name: /Resolved duplicates/ }).click(); await vis(page.getByText("Merged").first());
  });

  it("a pair where both students hold in-progress applications cannot be merged from the screen", async () => {
    await page.getByRole("tab", { name: /Pending review/ }).click();
    await page.locator("div").filter({ hasText: "Locked Bravo" }).getByRole("button", { name: "Review" }).last().click();
    const d = page.getByRole("dialog"); await vis(d.getByRole("alert")); await vis(d.getByText(/protected and cannot be merged/));
    expect(await d.getByRole("button", { name: "Merge", exact: true }).isDisabled()).toBe(true);
    await d.getByRole("button", { name: "Review later" }).click(); await page.getByRole("dialog").waitFor({ state: "detached", timeout: 30_000 });
    expect(await n("select count(*)::int n from public.duplicate_candidates where status='OPEN' and snoozed_until > now()")).toBe(1);
    await expect.poll(badge, { timeout: 20_000 }).toBe(0);                                                                      // snoozed items leave the badge until their date (re-read after the realtime-less refresh)
    expect(await n("select count(*)::int n from public.applications")).toBe(2);
  });

  it("integrations: CRM-only monitor with actionable fields and no Formspree anywhere", async () => {
    await adm("insert into public.webhook_events (provider, external_event_id, event_type, payload, status, attempts, next_retry_at, error) values ('WEBSITE','SRU27-E2EFAIL1','admission_enquiry','{}','FAILED',48,null,'Could not find the function public.x in the schema cache')");
    await page.goto(base + "/admin/integrations", { waitUntil: "networkidle", timeout: 120_000 });
    const m = page.getByTestId("website-monitor"); await vis(m);
    for (const t of ["Last enquiry received", "Processed", "Pending recovery", "Failed (needs attention)", "Last successful retry", "Duplicate submissions prevented"]) await vis(m.getByText(t).first());
    await vis(m.getByText("SRU27-E2EFAIL1")); await vis(m.getByText(/migration is missing/));
    expect(await m.getByRole("button", { name: "Retry now" }).isEnabled()).toBe(true);
    expect((await page.locator("body").innerText()).toLowerCase()).not.toContain("formspree");
    await page.screenshot({ path: `${SHOTS}/integrations.png` });
  });

  it("a counsellor has no Duplicate Review entry and cannot read review data", async () => {
    await login(ana, "ana@sru.test");
    await page.goto(base + "/counsellor/dashboard", { waitUntil: "networkidle", timeout: 120_000 });
    expect(await page.locator("aside").getByText("Duplicate Review").count()).toBe(0);
    await page.goto(base + "/admin/leads/duplicates", { waitUntil: "networkidle" });
    expect(await page.getByRole("tab", { name: /Pending review/ }).count()).toBe(0);
    expect(await n("select count(*)::int n from public.duplicate_candidates")).toBeGreaterThan(0);
  });
});
