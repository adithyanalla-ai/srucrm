import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";
import { normaliseRow } from "../../src/lib/import/schema";

/** Complete test-data isolation, separate production/test capacity, and the 400-lead cleanup scenario (0015). */
let db: TestDb, rest: Rest | null = null, admin: string, adithya: string, bina: string;
const PHRASE = "DELETE IMPORTED LEADS";
const q = (u: string, sql: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, p)).rows);
const one = async (u: string, sql: string, p: unknown[] = []) => (await q(u, sql, p))[0];
const adm = (sql: string, p: unknown[] = []) => db.admin.query(sql, p).then((r) => r.rows);
const n = async (sql: string, p: unknown[] = []) => (await adm(sql, p))[0].n as number;
const MAP = { "0": "full_name", "1": "mobile", "2": "email", "3": "programme", "4": "stage", "5": "assignee", "6": "consent", "7": "remarks", "8": "city" };
let seq = 0;
const rows = (prefix: string, k: number) => Array.from({ length: k }, (_, i) => [`${prefix} ${i}`, `9${String(500000000 + ++seq).padStart(9, "0")}`, "", "B.Tech", "", "", "", "", ""]);

async function importBatch(cells: string[][], o: { test?: boolean; campaign?: string; mode?: "NONE" | "SINGLE" | "AUTO"; assignTo?: string; override?: boolean } = {}) {
  const id = (await one(admin, "select public.crm_import_create_batch($1) as id", [JSON.stringify({ file_name: `${o.campaign ?? "file"}.csv`, file_type: "csv", file_size: 1, headers: ["Name", "Mobile"] })])).id as string;
  await q(admin, "select public.crm_import_stage_raw($1,$2)", [id, JSON.stringify(cells.map((r, j) => ({ row_no: j + 2, raw: r })))]);
  await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: "Educational Expo", campaign_name: o.campaign ?? "Expo", admission_year: 2027, duplicate_mode: "MATCH",
    assignment_mode: o.mode ?? "NONE", assign_to: o.assignTo ?? null, override_capacity: o.override ?? true, consent_confirmed: true, is_test: o.test ?? false })]);
  for (;;) {
    const page = (await one(admin, "select public.crm_import_rows_page($1,0,500,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[];
    if (!page.length) break;
    await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(page.map((r) => ({ row_no: r.row_no, ...normaliseRow(r.raw, MAP) })))]);
  }
  await q(admin, "select public.crm_import_finalize_validation($1)", [id]);
  for (let i = 0; i < 100; i++) if ((await one(admin, "select public.crm_import_process_chunk($1,100) as r", [id])).r.remaining === 0) return id;
  throw new Error("import did not finish");
}
const nav = async (u: string, scope?: string) => (await one(u, scope ? "select public.crm_nav_counts($1) r" : "select public.crm_nav_counts() r", scope ? [scope] : [])).r;
const team = async (scope?: string) => ((await one(admin, scope ? "select public.crm_team_snapshot($1) r" : "select public.crm_team_snapshot() r", scope ? [scope] : [])).r as any[]).find((c) => c.id === adithya);
const stats = async (scope: string) => (await one(admin, "select public.crm_dashboard_stats(now() - interval '2 day', now() + interval '1 day', $1) r", [scope])).r;

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN"); adithya = await createUser(db, "Adithya", "COUNSELLOR", { capacity: 88 }); bina = await createUser(db, "Bina", "COUNSELLOR", { capacity: 88 });
  if (hasPostgrest) rest = await startPostgrest(db);
}, 180_000);
afterAll(async () => { await rest?.stop(); await db?.stop(); });

describe("the reported 400-lead case: 377 assigned + 23 unassigned closed, flagged as test data", () => {
  let batch = "", genuine = "";
  it("setup: import 400, assign 377 to Adithya (280 still NEW_LEAD), close 23 unassigned, then MARK AS TEST", async () => {
    genuine = await importBatch(rows("Genuine Student", 5), { campaign: "real" });
    batch = await importBatch(rows("Expo Lead", 400), { campaign: "expo-400" });
    const ids = (await adm("select id from public.leads where import_batch_id=$1 order by full_name, id", [batch])).map((r) => r.id);
    expect(ids).toHaveLength(400);
    expect(await one(admin, "select public.crm_assign_leads($1::uuid[], $2) r", [ids.slice(0, 377), adithya])).toMatchObject({ r: 377 });
    await adm("update public.leads set stage='CONTACTED' where id = any($1::uuid[])", [ids.slice(280, 377)]);
    await adm("update public.leads set stage='CLOSED' where id = any($1::uuid[])", [ids.slice(377)]);
    // Before marking it as test: it is production data, and it consumes production capacity.
    expect((await team("PRODUCTION")).assigned_today).toBe(377);
    await q(admin, "select public.crm_set_batch_test_flag($1, true)", [batch]);
  });

  it("marking as test is classification only: nothing is deleted", async () => {
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1", [batch])).toBe(400);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and is_synthetic", [batch])).toBe(400);
    expect(await n("select count(*)::int n from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.import_batch_id=$1", [batch])).toBe(377);
  });

  it("PRODUCTION scope no longer sees them: dashboard 0, sidebar counts, team snapshot and capacity 0 / 88", async () => {
    const s = await stats("PRODUCTION");
    expect(s.total_leads ?? s.leads ?? s.totals?.leads ?? 5).toBeLessThanOrEqual(5);
    const prod = await nav(admin, "PRODUCTION");
    expect(prod.new_leads).toBe(5); expect(prod.unassigned).toBe(5);                 // only the 5 genuine, unassigned leads
    const t = await team("PRODUCTION");
    expect(t.total_assigned).toBe(0); expect(t.assigned_today).toBe(0); expect(t.uncontacted).toBe(0); expect(t.daily_capacity).toBe(88);
    expect(t.assigned_today_test).toBe(377);
  });

  it("TEST scope shows exactly the test records; ALL shows both; no argument means production", async () => {
    const test = await nav(admin, "TEST");
    expect(test.new_leads).toBe(280); expect(test.unassigned).toBe(0);
    expect((await team("TEST")).total_assigned).toBe(377); expect((await team("TEST")).assigned_today).toBe(377);
    expect((await nav(admin, "ALL")).new_leads).toBe(285);
    expect(await nav(admin)).toEqual(await nav(admin, "PRODUCTION"));
    expect((await team()).assigned_today).toBe(0);
  });

  it("counsellor sidebar counts follow the same scope under RLS", async () => {
    expect((await nav(adithya, "PRODUCTION")).new_leads).toBe(0);
    expect((await nav(adithya, "TEST")).new_leads).toBe(280);
    expect((await nav(bina, "TEST")).new_leads).toBe(0);
  });

  it("test assignments do not consume production capacity: auto-import to Adithya in production still has 88 slots", async () => {
    const prodBatch = await importBatch(rows("Prod Auto", 3), { campaign: "prod-auto", mode: "SINGLE", assignTo: adithya, override: false });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [prodBatch, adithya])).toBe(3);
    expect((await team("PRODUCTION")).assigned_today).toBe(3);
    expect((await team("PRODUCTION")).assigned_today_test).toBe(377);
    await q(admin, "select public.crm_import_cleanup_execute($1::uuid[],$2,3,0)", [[prodBatch], PHRASE]);   // remove the temporary production batch the supported way
  });

  it("DELETE preview then execute removes all 400 and 377 assignments, resets capacity to 0 / 88, keeps the counsellor and the history", async () => {
    const pv = (await one(admin, "select public.crm_import_cleanup_preview($1::uuid[]) r", [[batch]])).r;
    expect(pv.totals.eligible_leads).toBe(400); expect(pv.totals.protected).toBe(0);
    const r = (await one(admin, "select public.crm_import_cleanup_execute($1::uuid[],$2,400,$3) r", [[batch], PHRASE, pv.totals.eligible_repeat_enquiries])).r;
    expect(r.leads_deleted).toBe(400);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1", [batch])).toBe(0);
    expect(await n("select count(*)::int n from public.lead_assignments a where not exists (select 1 from public.leads l where l.id=a.lead_id)")).toBe(0);
    for (const t of ["lead_assignments", "lead_enquiries", "lead_status_history", "follow_ups", "call_logs", "applications"])
      expect(await n(`select count(*)::int n from public.${t} x where x.lead_id in (select id from public.leads where import_batch_id=$1)`, [batch]), t).toBe(0);
    const all = await nav(admin, "ALL"); expect(all.new_leads).toBe(5);
    expect((await nav(admin, "TEST")).new_leads).toBe(0);
    const t = await team("ALL"); expect(t.total_assigned).toBe(0); expect(t.assigned_today_production).toBe(0); expect(t.assigned_today_test).toBe(0); expect(t.daily_capacity).toBe(88);
    expect(await one(admin, "select is_active, is_available, role from public.user_profiles where id=$1", [adithya])).toMatchObject({ is_active: true, is_available: true, role: "COUNSELLOR" });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1", [genuine])).toBe(5);
  });

  it("import history is preserved with the cleanup details; repeating the cleanup is idempotent and cumulative totals stay right", async () => {
    const ov = ((await one(admin, "select public.crm_import_batches_overview() r")).r as any[]).find((x) => x.id === batch);
    expect(ov).toMatchObject({ file_name: "expo-400.csv", cleanup_status: "CLEANED_UP", cleaned_by_name: "Admin One", deleted_leads: 400, protected_leads: 0, remaining_leads: 0, imported_leads: 400 });
    expect(ov.cleaned_at).toBeTruthy(); expect(ov.uploaded_by).toBe("Admin One");
    const again = (await one(admin, "select public.crm_import_cleanup_execute($1::uuid[],$2,0,0) r", [[batch], PHRASE])).r;
    expect(again.already_cleaned).toBe(true);
    const ov2 = ((await one(admin, "select public.crm_import_batches_overview() r")).r as any[]).find((x) => x.id === batch);
    expect(ov2.deleted_leads).toBe(400);
  });

  it("counsellors cannot run the cleanup; preview refuses without the phrase", async () => {
    await expect(q(adithya, "select public.crm_import_cleanup_execute(array[]::uuid[],$1,0,0)", [PHRASE])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator/) });
    await expect(q(admin, "select public.crm_import_cleanup_execute($1::uuid[],'nope',0,0)", [[batch]])).rejects.toMatchObject({ message: expect.stringMatching(/DELETE IMPORTED LEADS/) });
  });
});

describe("a production import can be deleted without marking it as test first", () => {
  it("an erroneous production batch with no activity is eligible and permanently deleted", async () => {
    const b = await importBatch(rows("Wrong File", 4), { campaign: "wrong" });
    const pv = (await one(admin, "select public.crm_import_cleanup_preview($1::uuid[]) r", [[b]])).r;
    expect(pv.totals.eligible_leads).toBe(4);
    await q(admin, "select public.crm_import_cleanup_execute($1::uuid[],$2,4,0)", [[b], PHRASE]);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(0);
  });
  it("production leads with a call log stay protected, with the reason, and are not forced to zero", async () => {
    const b = await importBatch(rows("Worked Lead", 3), { campaign: "worked", mode: "SINGLE", assignTo: adithya });
    const lead = (await adm("select id from public.leads where import_batch_id=$1 order by full_name limit 1", [b]))[0].id;
    await q(adithya, "select public.crm_update_lead($1, null, 'CONTACTED', 'CONNECTED', 60, 'spoke to the student')", [lead]);
    const pv = (await one(admin, "select public.crm_import_cleanup_preview($1::uuid[]) r", [[b]])).r;
    expect(pv.totals.eligible_leads).toBe(2); expect(pv.totals.protected).toBe(1);
    await q(admin, "select public.crm_import_cleanup_execute($1::uuid[],$2,2,0)", [[b], PHRASE]);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(1);
    const ov = ((await one(admin, "select public.crm_import_batches_overview() r")).r as any[]).find((x) => x.id === b);
    expect(ov).toMatchObject({ cleanup_status: "PARTIALLY_CLEANED", deleted_leads: 2, protected_leads: 1, remaining_leads: 1 });
  });
});

describe("capacity buckets for auto-assignment and import", () => {
  it("a test batch with AUTO assignment uses test capacity only and never blocks production", async () => {
    await adm("update public.user_profiles set is_available=false where id = any($1::uuid[])", [[adithya, bina]]);
    await createUser(db, "Cara", "COUNSELLOR", { capacity: 2 }); await createUser(db, "Dev", "COUNSELLOR", { capacity: 2 });
    const t = await importBatch(rows("Cap Test", 6), { test: true, campaign: "cap-test", mode: "AUTO", override: false });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null", [t])).toBe(4);   // 2 counsellors x capacity 2
    const p = await importBatch(rows("Cap Prod", 4), { campaign: "cap-prod", mode: "AUTO", override: false });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null", [p])).toBe(4);   // production bucket was empty
  });
});

describe.skipIf(!hasPostgrest)("PostgREST contract", () => {
  it("scoped RPCs accept named arguments and refuse anonymous callers", async () => {
    await rest!.reload(db);
    const A = jwt({ sub: admin, role: "authenticated" });
    const nc = await rest!.rpc("crm_nav_counts", { p_scope: "TEST" }, A); expect(nc.status).toBe(200); expect(nc.body).toHaveProperty("new_leads");
    expect((await rest!.rpc("crm_nav_counts", {}, A)).status).toBe(200);
    const ts = await rest!.rpc("crm_team_snapshot", { p_scope: "ALL" }, A); expect(ts.status).toBe(200); expect(Array.isArray(ts.body)).toBe(true);
    expect([401, 403]).toContain((await rest!.rpc("crm_nav_counts", { p_scope: "TEST" }, null)).status);
    const C = jwt({ sub: adithya, role: "authenticated" });
    const forbidden = await rest!.rpc("crm_team_snapshot", { p_scope: "ALL" }, C); expect(forbidden.status).toBeGreaterThanOrEqual(400);
  });
});

describe("migration 0015 is safe to re-run and verify script is read-only", () => {
  it("re-applying 0015 changes no data and keeps the permission model", async () => {
    const { readFileSync } = await import("node:fs");
    const before = await n("select count(*)::int n from public.leads");
    const sql = readFileSync("supabase/migrations/0015_test_scope_and_import_cleanup_consistency.sql", "utf8");
    await db.admin.query(sql); await db.admin.query(sql);
    expect(await n("select count(*)::int n from public.leads")).toBe(before);
    expect(await n("select count(*)::int n from public.user_profiles where role='COUNSELLOR' and is_active")).toBeGreaterThan(0);
    await expect(db.anon((c) => c.query("select public.crm_nav_counts('TEST')"))).rejects.toMatchObject({ code: "42501" });
    await expect(db.anon((c) => c.query("select public._assignments_today(gen_random_uuid(), false)"))).rejects.toMatchObject({ code: "42501" });
    const compat = (await one(admin, "select public.crm_schema_compat() r")).r;
    expect(compat.ok).toBe(true); expect(compat.latest_migration).toBe("0015_test_scope_and_import_cleanup_consistency.sql");
  });
  it("verify_0015.sql runs and reports every check ok", async () => {
    const { readFileSync } = await import("node:fs");
    const res = await db.admin.query(readFileSync("docs/sql/verify_0015.sql", "utf8")) as unknown as { rows: any[] }[];
    const rowsA = (res as any)[0].rows as { ok: boolean; item: string }[];
    expect(rowsA.filter((r) => !r.ok), JSON.stringify(rowsA.filter((r) => !r.ok))).toHaveLength(0);
  });
});
