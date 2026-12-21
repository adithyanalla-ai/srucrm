import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { auditLayout, fmt } from "./support/layout";
import { createUser, freePort, startDb, type TestDb } from "../db/harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "../db/postgrest";

/**
 * Responsive layout audit of every CRM page (real browser, real rendered DOM): the actual Next.js app (dev server), real Chromium, a real PostgREST over the migrated
 * database, and a tiny stand-in for Supabase Auth. Runs only with E2E=1 (it starts a Next.js dev server, so it is slow):
 *   E2E=1 AUDIT=1 npx vitest run tests/e2e/layout-audit.test.ts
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

import fs from "node:fs";
const svc = async (q: string, p: unknown[] = []) => db.service(async (c) => (await c.query(q, p)).rows);
const asU = async (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
const VIEWPORTS: [number, number][] = (process.env.VPS ?? "320x740,390x844,768x1024,1024x768,1366x768,1920x1080").split(",").map((s) => s.split("x").map(Number) as [number, number]);
const ADMIN_PAGES = ["dashboard", "leads", "leads?view=new", "leads/unassigned", "leads?view=assigned", "pipeline", "follow-ups", "leads/duplicates", "import-history", "social-inbox", "whatsapp", "calls", "applications", "admissions", "analytics", "analytics/campaigns", "reports", "integrations", "settings", "audit-logs", "counsellors", "assignments", "team-performance", "notifications", "import-export", "settings/data-management"];
const COUNSELLOR_PAGES = ["dashboard", "leads", "leads?view=new", "follow-ups?tab=today", "applications", "calendar", "inbox", "social-inbox", "performance", "profile", "notifications"];

const ZOOMS = (process.env.ZOOMS || "0.8,1,1.25,1.5").split(",").map(Number);
const MATRIX_VPS: [number, number][] = (process.env.MVPS || "320x740,390x844,768x1024,1024x768,1280x800,1366x768,1440x900,1920x1080,2560x1440").split(",").map((s) => s.split("x").map(Number) as [number, number]);
/** A browser context for a "screen" of W×H at browser zoom z: the page lays out at (W/z)×(H/z) CSS pixels, exactly what zooming the browser does. */
async function openAs(role: "admin" | "counsellor", w: number, h: number, zoom = 1, collapsed = false) {
  await ctx.close(); ctx = await browser.newContext({ viewport: { width: Math.round(w / zoom), height: Math.round(h / zoom) }, deviceScaleFactor: zoom });
  await ctx.addInitScript((c: boolean) => { try { localStorage.setItem("sru-sidebar", c ? "1" : "0"); } catch { /* */ } }, collapsed);
  page = await ctx.newPage(); await login(role === "admin" ? admin : ana, role === "admin" ? "admin.one@sru.test" : "ana@sru.test");
}
const INBOX = { panels: ["social-thread", "social-list-panel", "social-empty", "social-select"], minPanel: { "social-thread": 280, "social-list-panel": 240, "social-empty": 280, "social-select": 240 } as Record<string, number> };
const strict: string[] = [];
const check = async (tag: string, o: any = { header: true }) => { const i = await auditLayout(page, { header: true, ...o }); for (const x of fmt(i)) strict.push(`${tag} → ${x}`); };
const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png` });
const mockStatus = (configured: boolean) => page.route("**/api/integrations/status", (r: any) => r.fulfill({ json: { ok: true, data: { rows: [], serviceRole: true, present: configured ? { META_INSTAGRAM: [{ name: "X", set: true }], META_FACEBOOK: [{ name: "Y", set: true }] } : { META_INSTAGRAM: [{ name: "X", set: false }], META_FACEBOOK: [{ name: "Y", set: false }] }, urls: {}, summary: {}, failedBy: {} } } }));
const LONG = "Venkata Satyanarayana Raghavendra Prasad Chintalapudi-Subramanyam";
const issuesAll: Record<string, string[]> = {};
let seq = 0; const mob = () => `9${String(860000000 + ++seq).padStart(9, "0")}`;

describe.skipIf(!RUN)("layout audit", () => {
  it("social inbox empty states: not configured (admin: Connect accounts), configured but empty, counsellor, at every width", async () => {
    for (const [w, h] of [[320, 740], [768, 1024], [1366, 768], [1920, 1080]] as [number, number][]) {
      await openAs("admin", w, h); await mockStatus(false); await page.goto(`${base}/admin/social-inbox`, { waitUntil: "domcontentloaded" });
      await vis(page.locator('[data-testid="social-empty"][data-state="unconfigured"]')); await vis(page.getByRole("link", { name: "Connect accounts" })); await check(`empty-unconfigured ${w}`, INBOX); await shot(`social-empty-unconfigured-${w}`);
      await page.unroute("**/api/integrations/status"); await mockStatus(true); await page.reload({ waitUntil: "domcontentloaded" });
      await vis(page.locator('[data-testid="social-empty"][data-state="waiting"]')); expect(await page.getByRole("link", { name: "Connect accounts" }).count()).toBe(0); await check(`empty-waiting ${w}`, INBOX); await shot(`social-empty-waiting-${w}`);
      await openAs("counsellor", w, h); await page.goto(`${base}/counsellor/social-inbox`, { waitUntil: "domcontentloaded" });
      await vis(page.locator('[data-testid="social-empty"][data-state="assigned"]')); expect(await page.getByRole("link", { name: "Connect accounts" }).count()).toBe(0); await check(`empty-counsellor ${w}`, INBOX); await shot(`social-empty-counsellor-${w}`);
    }
    expect(strict, strict.join("\n")).toEqual([]);
  }, 300_000);

  it("seeds realistic, awkward data (long names, programmes, campaigns, Lead IDs, social conversations, applications)", async () => {
    const IG = "ig-audit", FB = "page-audit";
    for (let i = 0; i < 14; i++) {
      const r = (await asU(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: i % 3 === 0 ? LONG : `Student Number ${i}`, mobile: mob(), programme: i % 2 ? "Bachelor of Technology in Computer Science and Engineering (Artificial Intelligence & Machine Learning)" : "MBA", district: "Visakhapatnam", state: "Andhra Pradesh" }), i % 2 ? ana : ben]))[0].r; void r;
    }
    for (let i = 0; i < 4; i++) await svc("select public.crm_ingest_lead($1::jsonb)", [JSON.stringify({ channel: "WEBSITE", acquisition_source: "WEBSITE", external_id: `aud-${i}`, full_name: `Web Visitor ${i}`, mobile: mob(), programme: "B.Sc", admission_year: 2027, consent: true, campaign_name: "Admissions 2027 – Regional Telugu Reels – Hyderabad & Vijayawada – Retargeting Phase 2", utm_source: "instagram" })]);
    for (let i = 0; i < 3; i++) await asU(ana, "select public.crm_application_start_new('ONLINE',$1::jsonb,'{}'::jsonb,null,false) r", [JSON.stringify({ full_name: i ? `Applicant ${i}` : LONG, mobile: mob() })]);
    await svc("select public.crm_social_upsert_account($1::jsonb)", [JSON.stringify({ platform: "INSTAGRAM", external_id: IG, username: "sruraipurofficial" })]);
    await svc("select public.crm_social_upsert_account($1::jsonb)", [JSON.stringify({ platform: "FACEBOOK", external_id: FB })]);
    const long = "I would like to know about the complete admission process, fee structure, scholarship eligibility, hostel facilities, placement record and eligibility for the Bachelor of Technology programme because my son scored 82 percent in intermediate MPC. " + "https://example.com/" + "a".repeat(120);
    const ing = async (o: any) => (await svc("select public.crm_social_ingest($1::jsonb) r", [JSON.stringify({ platform: "INSTAGRAM", account_external_id: IG, direction: "INBOUND", kind: "text", message_id: `a-${++seq}`, ...o })]))[0].r;
    const c1 = await ing({ participant_id: "i1", participant_name: LONG, participant_username: "venkata_satyanarayana_raghavendra_prasad_official_2007", body: long });
    await ing({ participant_id: "i1", message_id: "a-att", kind: "image", body: null, attachments: [{ kind: "image", url: "https://scontent.cdninstagram.com/x.jpg", name: "marksheet-intermediate-2025-final-scan-very-long-file-name.jpg" }] });
    await ing({ participant_id: "i2", participant_name: "Sita", body: "Hello" });
    await ing({ platform: "FACEBOOK", account_external_id: FB, participant_id: "f1", participant_name: "Ramesh Babu", body: "Fee details please?" });
    await asU(admin, "select public.crm_social_assign($1,$2)", [c1.conversation_id, ana]);
    fs.writeFileSync("/tmp/audit-conv.txt", c1.conversation_id);
  });

  const only = process.env.PAGES_ONLY ? process.env.PAGES_ONLY.split(",") : undefined;
  const run = (role: "admin" | "counsellor", pages: string[]) => it(`${role}: every page at every viewport has no overflow / clipped controls / header overlap`, async () => {
    for (const [w, h] of VIEWPORTS) {
      await ctx.close(); ctx = await browser.newContext({ viewport: { width: w, height: h } }); page = await ctx.newPage(); await login(role === "admin" ? admin : ana, role === "admin" ? "admin.one@sru.test" : "ana@sru.test");
      for (const p of pages.filter((x) => !only || only.includes(x))) {
        await page.goto(`${base}/${role}/${p}`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(1500);
        const issues = await auditLayout(page, { header: true }); if (process.env.PRINT) for (const i of issues) console.log("ISSUE", role, p, w, i.kind, i.detail.slice(0, 400));
        if (issues.length) issuesAll[`${role}/${p} @${w}x${h}`] = fmt(issues);
        if (process.env.SHOTS_ALL) await page.screenshot({ path: `${SHOTS}/audit-${role}-${p.replace(/[/?=]/g, "_")}-${w}.png` });
      }
    }
    fs.writeFileSync(`/tmp/audit-${role}.json`, JSON.stringify(issuesAll, null, 1));
  }, 1_200_000);
  run("admin", ADMIN_PAGES); run("counsellor", COUNSELLOR_PAGES);

  it("MATRIX: key pages × 9 resolutions × sidebar expanded/collapsed × zoom 80/100/125/150 — no overflow, clipped controls, overlaps or collapsed panels", async () => {
    const out: string[] = []; let combos = 0;
    for (const [w, h] of MATRIX_VPS) for (const collapsed of [false, true]) for (const z of ZOOMS) {
      await openAs("admin", w, h, z, collapsed); const tag = `${w}x${h} ${collapsed ? "collapsed" : "expanded"} zoom${Math.round(z * 100)}`;
      for (const p of ["dashboard", "leads", "applications", "social-inbox"]) {
        await page.goto(`${base}/admin/${p}`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(p === "social-inbox" ? 1800 : 1000);
        for (const x of fmt(await auditLayout(page, { header: true, ...(p === "social-inbox" ? INBOX : {}) }))) out.push(`${tag} ${p} → ${x}`); combos++;
        if (p === "social-inbox" && z === 1) await shot(`matrix-inbox-${w}-${collapsed ? "collapsed" : "expanded"}`);
      }
      await page.goto(`${base}/admin/social-inbox?c=${fs.readFileSync("/tmp/audit-conv.txt", "utf8")}`, { waitUntil: "domcontentloaded" }); await vis(page.locator('[data-testid="social-thread"]'));
      for (const x of fmt(await auditLayout(page, { header: true, ...INBOX }))) out.push(`${tag} inbox-selected → ${x}`); combos++;
      if (z === 1) await shot(`matrix-selected-${w}-${collapsed ? "collapsed" : "expanded"}`);
    }
    fs.writeFileSync("/tmp/matrix.json", JSON.stringify({ combos, issues: out }, null, 1)); console.log("MATRIX combos", combos, "issues", out.length);
    expect(out, out.slice(0, 40).join("\n")).toEqual([]);
  }, 3_000_000);

  it("SOCIAL STATES: populated, selected, long text/username, attachments, drawer, composer, templates dialog, both roles, every mode", async () => {
    const id = fs.readFileSync("/tmp/audit-conv.txt", "utf8"); const out: string[] = [];
    for (const [w, h] of [[320, 740], [390, 844], [768, 1024], [1024, 768], [1280, 800], [1366, 768], [1440, 900], [1920, 1080], [2560, 1440]] as [number, number][]) {
      for (const role of ["admin", "counsellor"] as const) {
        await openAs(role, w, h); const base_ = `${base}/${role}/social-inbox`;
        await page.goto(base_, { waitUntil: "domcontentloaded" }); await vis(page.locator('[data-testid="social-row"]').first());
        for (const x of fmt(await auditLayout(page, { header: true, ...INBOX }))) out.push(`${role} ${w} populated → ${x}`);
        const sel = await page.locator('[data-testid="social-select"]').count(); const mode = await page.locator('[data-testid="social-workspace"]').getAttribute("data-mode"); if (mode !== "narrow" && sel !== 1) out.push(`${role} ${w}: expected the "Select a conversation" state`);
        await shot(`social-populated-${role}-${w}`);
        await page.goto(`${base_}?c=${id}`, { waitUntil: "domcontentloaded" }); await vis(page.locator('[data-testid="social-thread"]')); await page.waitForTimeout(500);
        for (const x of fmt(await auditLayout(page, { header: true, ...INBOX }))) out.push(`${role} ${w} selected → ${x}`);
        const composer = page.getByLabel(/Reply|message/i).last(); if (await page.getByRole("tab", { name: "Reply", exact: true }).count()) { const b = await page.getByRole("button", { name: "Send" }).boundingBox(); if (!b || b.x + b.width > (await page.evaluate(() => document.documentElement.clientWidth)) + 1) out.push(`${role} ${w}: Send button not reachable`); }
        void composer; await shot(`social-selected-${role}-${w}`);
        const drawerBtn = page.getByRole("button", { name: "Student info" });
        if (await drawerBtn.count()) { await drawerBtn.click(); await vis(page.locator('[data-testid="social-details"]')); await page.waitForTimeout(400); for (const x of fmt(await auditLayout(page, { header: false }))) out.push(`${role} ${w} drawer → ${x}`); await shot(`social-drawer-${role}-${w}`); await page.keyboard.press("Escape"); }
        else if (mode === "wide") { const dw = (await page.locator('[data-testid="social-details"]').boundingBox())?.width ?? 0; if (dw < 280 || dw > 360) out.push(`${role} ${w}: inline student panel is ${Math.round(dw)}px`); }
        if (role === "admin") { await page.getByRole("button", { name: "Back to conversations" }).click().catch(() => {}); await page.goto(base_, { waitUntil: "domcontentloaded" }); await vis(page.locator('[data-testid="social-row"]').first()); await page.waitForTimeout(500); await page.getByRole("button", { name: "Reply templates" }).click(); await page.getByRole("dialog").waitFor({ state: "visible", timeout: 8000 }).catch(async () => { out.push(`admin ${w}: templates dialog did not open; body=${(await page.locator("main").innerText()).slice(0, 80)}`); }); for (const x of fmt(await auditLayout(page, { header: false }))) out.push(`admin ${w} templates → ${x}`); if (w === 390 || w === 1366) await shot(`social-templates-${w}`); await page.keyboard.press("Escape"); }
      }
    }
    expect(out, out.join("\n")).toEqual([]);
  }, 1_500_000);
});
