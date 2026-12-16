import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";

/**
 * Reproduces the production incident: the application calls crm_dashboard_stats(p_from, p_to, p_scope) but the database only has the
 * two-argument functions. Verifies migration 0013 repairs every starting state, through a real PostgREST (named-argument RPC resolution).
 */
const RANGE = { p_from: "2000-01-01T00:00:00Z", p_to: "2100-01-01T00:00:00Z" };
const SCOPED = ["crm_dashboard_stats", "crm_chart_data", "crm_source_analytics", "crm_campaign_performance", "crm_team_performance"];
const ARGS3 = "p_from timestamp with time zone, p_to timestamp with time zone, p_scope text";
const ARGS2 = "p_from timestamp with time zone, p_to timestamp with time zone";
const sigs = async (db: TestDb) => (await db.admin.query(`select p.proname n, pg_get_function_identity_arguments(p.oid) a, p.prorettype::regtype::text r,
  has_function_privilege('authenticated', p.oid, 'execute') auth, has_function_privilege('anon', p.oid, 'execute') anon, exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') pub
  from pg_proc p where p.pronamespace='public'::regnamespace and p.proname = any($1) order by 1, 2`, [SCOPED])).rows as { n: string; a: string; r: string; auth: boolean; anon: boolean; pub: boolean }[];
async function seed(db: TestDb) {
  const admin = await createUser(db, "Admin One", "ADMIN"), c1 = await createUser(db, "Counsellor One", "COUNSELLOR");
  for (let i = 0; i < 5; i++) await db.admin.query("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: `Student ${i}`, mobile: `+9198000000${i}0`, admission_year: 2027 })]);
  const ids = (await db.admin.query("select id from public.leads order by created_at, id")).rows.map((r) => r.id as string);
  await db.admin.query("update public.leads set is_synthetic = true where id = any($1)", [ids.slice(3)]);                // 3 production, 2 test
  await db.admin.query("update public.leads set assigned_to = $2 where id = any($1)", [[ids[0], ids[3]], c1]);           // counsellor owns 1 production + 1 test
  return { admin, c1, ids };
}

describe("migration 0013 against the production-like 0011 database (only two-argument analytics functions)", () => {
  let db: TestDb, rest: Rest | null = null, admin: string, c1: string;
  beforeAll(async () => {
    db = await startDb({ upTo: "0011" });
    ({ admin, c1 } = await seed(db));
    if (hasPostgrest) rest = await startPostgrest(db);
  }, 180_000);
  afterAll(async () => { await rest?.stop(); await db?.stop(); });
  const A = () => jwt({ sub: admin, role: "authenticated" }), C = () => jwt({ sub: c1, role: "authenticated" });

  it("the starting state matches the incident: only the two-argument functions exist", async () => {
    const s = await sigs(db);
    expect(s.map((x) => `${x.n}(${x.a})`).sort()).toEqual(SCOPED.filter((n) => n !== "crm_source_analytics" && n !== "crm_campaign_performance").map((n) => `${n}(${ARGS2})`).concat([`crm_campaign_performance(${ARGS2})`, `crm_source_analytics(${ARGS2})`]).sort());
  });
  it.skipIf(!hasPostgrest)("PostgREST rejects the application's call with exactly the reported error; the old call still works", async () => {
    await rest!.reload(db);
    const r = await rest!.rpc("crm_dashboard_stats", { ...RANGE, p_scope: "PRODUCTION" }, A());
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ code: "PGRST202" });
    expect(r.body.message).toBe("Could not find the function public.crm_dashboard_stats(p_from, p_scope, p_to) in the schema cache");
    for (const fn of ["crm_chart_data", "crm_team_performance"]) expect((await rest!.rpc(fn, { ...RANGE, p_scope: "ALL" }, A())).body.message).toContain(`${fn}(p_from, p_scope, p_to)`);
    expect((await rest!.rpc("crm_dashboard_stats", RANGE, A())).status).toBe(200);
  });
  it("0013 applies directly on a database that never received 0012 (partial or failed 0012 is irrelevant)", async () => {
    await applyMigration(db, "0013");
    const s = await sigs(db);
    for (const n of SCOPED) { expect(s.find((x) => x.n === n && x.a === ARGS3), `${n} 3-arg`).toBeTruthy(); expect(s.find((x) => x.n === n && x.a === ARGS2), `${n} 2-arg`).toBeTruthy(); }
    expect(s).toHaveLength(10);
    for (const x of s) { expect(x.r, x.n).toBe("jsonb"); expect(x.auth, `${x.n}(${x.a}) authenticated`).toBe(true); expect(x.anon, `${x.n} anon`).toBe(false); expect(x.pub, `${x.n} public`).toBe(false); }
    expect((await db.admin.query("select count(*)::int n from pg_proc where proname in ('crm_test_cleanup_preview','crm_test_cleanup_execute','crm_assignment_audit','crm_set_batch_test_flag','crm_schema_compat')")).rows[0].n).toBe(5);
  });
  it.skipIf(!hasPostgrest)("after a schema reload the same request succeeds for every scope value, and the data is untouched", async () => {
    await rest!.reload(db);
    const get = async (scope: string, tok = A()) => (await rest!.rpc("crm_dashboard_stats", { ...RANGE, p_scope: scope }, tok));
    expect((await get("PRODUCTION")).body).toMatchObject({ total_unique: 3, scope: "PRODUCTION" });
    expect((await get("TEST")).body).toMatchObject({ total_unique: 2, scope: "TEST" });
    expect((await get("ALL")).body).toMatchObject({ total_unique: 5, scope: "ALL" });
    expect((await rest!.rpc("crm_dashboard_stats", RANGE, A())).body.total_unique).toBe(3);                          // legacy call = production only
    expect((await rest!.rpc("crm_chart_data", { ...RANGE, p_scope: "ALL" }, A())).body.funnel[0].count).toBe(5);
    expect((await rest!.rpc("crm_chart_data", { ...RANGE, p_scope: "TEST" }, A())).body.funnel[0].count).toBe(2);
    expect((await rest!.rpc("crm_source_analytics", { ...RANGE, p_scope: "ALL" }, A())).status).toBe(200);
    expect((await rest!.rpc("crm_campaign_performance", { ...RANGE, p_scope: "TEST" }, A())).status).toBe(200);
    const team = await rest!.rpc("crm_team_performance", { ...RANGE, p_scope: "TEST" }, A());
    expect(team.status).toBe(200); expect(team.body.find((t: any) => t.id === c1).leads_assigned).toBe(0);            // assignment events only exist for production leads here
    expect((await db.admin.query("select count(*)::int n from public.leads")).rows[0].n).toBe(5);
    expect((await db.admin.query("select count(*)::int n from public.user_profiles")).rows[0].n).toBe(2);
  });
  it.skipIf(!hasPostgrest)("the exact parameter names are the contract: a differently named argument is not accepted", async () => {
    expect((await rest!.rpc("crm_dashboard_stats", { ...RANGE, scope: "ALL" }, A())).body).toMatchObject({ code: "PGRST202" });
    expect((await rest!.rpc("crm_dashboard_stats", { from: RANGE.p_from, to: RANGE.p_to, p_scope: "ALL" }, A())).body).toMatchObject({ code: "PGRST202" });
  });
  it.skipIf(!hasPostgrest)("the dashboard's Recent leads / Next follow-ups / Recent status changes queries follow the same scope through the API", async () => {
    const ids = (await db.admin.query("select id, is_synthetic from public.leads order by created_at, id")).rows;
    for (const l of ids) {
      await db.admin.query("insert into public.follow_ups (lead_id, counsellor_id, type, scheduled_at, status) values ($1,$2,'PHONE_CALL', now() + interval '1 day','PENDING')", [l.id, c1]);
      await db.admin.query("insert into public.lead_status_history (lead_id, previous_stage, new_stage, changed_by) values ($1,'NEW_LEAD','CONTACTED',$2)", [l.id, admin]);
    }
    const n = async (path: string) => (await rest!.get(path, A())).body.length;
    expect(await n("/leads?select=id&deleted_at=is.null&is_synthetic=eq.false")).toBe(3);
    expect(await n("/leads?select=id&deleted_at=is.null&is_synthetic=eq.true")).toBe(2);
    expect(await n("/follow_ups?select=id,leads!inner(full_name,is_synthetic)&status=eq.PENDING&leads.is_synthetic=eq.false")).toBe(3);
    expect(await n("/follow_ups?select=id,leads!inner(full_name,is_synthetic)&status=eq.PENDING&leads.is_synthetic=eq.true")).toBe(2);
    expect(await n("/lead_status_history?select=id,leads!inner(full_name,is_synthetic)&leads.is_synthetic=eq.false")).toBeGreaterThanOrEqual(3);
    expect((await rest!.get("/lead_status_history?select=id,leads!inner(full_name,is_synthetic)&leads.is_synthetic=eq.true", A())).body.every((r: any) => r.leads.is_synthetic === true)).toBe(true);
    expect((await rest!.get("/leads?select=id&is_synthetic=eq.true", C())).body.length).toBe(1);                 // counsellor: only their own test lead
  });
  it.skipIf(!hasPostgrest)("access isolation through the API: counsellor sees only their leads, only admins get team performance, anon gets nothing", async () => {
    const own = async (scope: string) => (await rest!.rpc("crm_dashboard_stats", { ...RANGE, p_scope: scope }, C())).body.total_unique;
    expect([await own("PRODUCTION"), await own("TEST"), await own("ALL")]).toEqual([1, 1, 2]);
    const t = await rest!.rpc("crm_team_performance", { ...RANGE, p_scope: "ALL" }, C());
    expect(t.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(t.body)).toMatch(/Administrator/);
    expect((await rest!.rpc("crm_team_performance", RANGE, C())).status).toBeGreaterThanOrEqual(400);                // the legacy signature is just as protected
    for (const fn of SCOPED) expect([401, 403], fn).toContain((await rest!.rpc(fn, { ...RANGE, p_scope: "ALL" }, null)).status);
    for (const fn of ["crm_assignment_audit", "crm_schema_compat"]) { expect((await rest!.rpc(fn, {}, C())).status, fn).toBeGreaterThanOrEqual(400); expect([401, 403]).toContain((await rest!.rpc(fn, {}, null)).status); }
  });
  it.skipIf(!hasPostgrest)("the compatibility report is admin-only, read-only, names objects only and exposes no personal data or secrets", async () => {
    const ok = await rest!.rpc("crm_schema_compat", {}, A());
    expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ ok: true, missing: [], required_migration: "0013_fix_scoped_dashboard_functions.sql" });
    // a missing function and a revoked permission are both reported by name
    await db.admin.query(`alter function public.crm_chart_data(timestamptz, timestamptz, text) rename to crm_chart_data_off`);
    await db.admin.query(`revoke execute on function public.crm_dashboard_stats(timestamptz, timestamptz, text) from authenticated`);
    const bad = (await rest!.rpc("crm_schema_compat", {}, A())).body;
    expect(bad.ok).toBe(false);
    expect(bad.missing).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "function", name: "crm_chart_data" }), expect.objectContaining({ kind: "permission", name: "crm_dashboard_stats" })]));
    await db.admin.query(`alter function public.crm_chart_data_off(timestamptz, timestamptz, text) rename to crm_chart_data`);
    await db.admin.query(`grant execute on function public.crm_dashboard_stats(timestamptz, timestamptz, text) to authenticated`);
    expect((await rest!.rpc("crm_schema_compat", {}, A())).body.ok).toBe(true);
    expect(JSON.stringify(bad)).not.toMatch(/@sru\.test|Student \d|Counsellor One|9800|secret|apikey|jwt/i);
  });
  it.skipIf(!hasPostgrest)("assignment audit and cleanup preview/execute are reachable through the API with the same isolation", async () => {
    expect((await rest!.rpc("crm_assignment_audit", {}, A())).body.totals).toBeTruthy();
    const b = (await rest!.rpc("crm_import_create_batch", { p: { file_name: "x.csv", file_type: "csv", file_size: 1, headers: ["a"] } }, A())).body;
    const batch = typeof b === "string" ? b : b.id ?? b;
    expect((await rest!.rpc("crm_test_cleanup_preview", { p_batch: batch }, A())).body).toMatchObject({ eligible_leads: 0 });
    expect((await rest!.rpc("crm_test_cleanup_preview", { p_batch: batch }, C())).status).toBeGreaterThanOrEqual(400);
    const wrong = await rest!.rpc("crm_test_cleanup_execute", { p_batch: batch, p_phrase: "delete test data", p_expected: 1 }, A());
    expect(wrong.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(wrong.body)).toMatch(/DELETE TEST DATA/);
    expect((await db.admin.query("select count(*)::int n from public.leads")).rows[0].n).toBe(5);
  });
  it("re-running 0013 (and then 0012 on top) is harmless: same signatures, grants and data", async () => {
    const before = JSON.stringify(await sigs(db)); const n = (await db.admin.query("select count(*)::int n from public.leads")).rows[0].n;
    await applyMigration(db, "0013"); await applyMigration(db, "0013");
    expect(JSON.stringify(await sigs(db))).toBe(before);
    await applyMigration(db, "0012");                                                                                // an old script applied afterwards must not break the app either
    await applyMigration(db, "0013");
    expect(JSON.stringify(await sigs(db))).toBe(before);
    expect((await db.admin.query("select count(*)::int n from public.leads")).rows[0].n).toBe(n);
    const text = (await import("node:fs")).readFileSync("supabase/migrations/0013_fix_scoped_dashboard_functions.sql", "utf8").replace(/--.*$/gm, "");
    expect(text).not.toMatch(/cron\.|vault\.|truncate|auth\.users|disable row level security|grant execute on all functions|(?<![a-z])to (anon|public)\b/i);   // cron jobs, secrets, auth and RLS are never touched
  });
});

describe("the normal upgrade path and the failure mode that leaves 0012 absent", () => {
  it("0011 → 0012 → 0013 works and equals the signatures of 0011 → 0013", async () => {
    const a = await startDb({ upTo: "0011" }), b = await startDb({ upTo: "0011" });
    try {
      await applyMigration(a, "0012"); await applyMigration(a, "0013"); await applyMigration(b, "0013");
      expect(await sigs(a)).toEqual(await sigs(b));
      const fns = async (d: TestDb) => (await d.admin.query("select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' f from pg_proc p where pronamespace='public'::regnamespace and (proname like 'crm\\_%' or proname like '\\_%') order by 1")).rows.map((r) => r.f);
      expect(await fns(a)).toEqual(await fns(b));
    } finally { await a.stop(); await b.stop(); }
  }, 120_000);
  it("a pre-existing analytics function with a different return type aborts 0012 atomically (nothing from it remains) and 0013 still recovers", async () => {
    const d = await startDb({ upTo: "0011" });
    try {
      await seed(d);
      await d.admin.query("drop function public.crm_chart_data(timestamptz, timestamptz)");
      await d.admin.query("create function public.crm_chart_data(p_from timestamptz, p_to timestamptz) returns json language sql stable as $$ select '{}'::json $$");
      await d.admin.query("grant execute on function public.crm_chart_data(timestamptz, timestamptz) to authenticated");
      await expect(applyMigration(d, "0012")).rejects.toThrow(/cannot change return type/);
      // a SQL-editor script is one transaction: the failed 0012 left no trace, which is exactly "no three-argument functions exist"
      expect((await d.admin.query("select count(*)::int n from pg_proc where proname = 'crm_dashboard_stats'")).rows[0].n).toBe(1);
      expect((await d.admin.query("select count(*)::int n from information_schema.columns where table_name='import_batches' and column_name='is_test'")).rows[0].n).toBe(0);
      await applyMigration(d, "0013");
      expect((await sigs(d)).find((x) => x.n === "crm_chart_data" && x.a === ARGS2)?.r).toBe("jsonb");
      expect((await d.admin.query("select count(*)::int n from pg_proc where proname = 'crm_dashboard_stats'")).rows[0].n).toBe(2);
      expect((await d.admin.query("select (public.crm_dashboard_stats(now() - interval '1 year', now() + interval '1 day', 'ALL')->>'total_unique')::int n")).rows[0].n).toBe(5);
    } finally { await d.stop(); }
  }, 120_000);
});

describe("the read-only verification script shipped for administrators", () => {
  it("reports ok = true for every row on a correctly migrated database and false on the incident database", async () => {
    const sql = (await import("node:fs")).readFileSync("docs/sql/verify_0013.sql", "utf8");
    const good = await startDb(); const old = await startDb({ upTo: "0011" });
    try {
      const g = (await good.admin.query(sql)).rows; expect(g.length).toBe(13 + 7 + 1); expect(g.every((r) => r.ok === true)).toBe(true);
      const o = (await old.admin.query(sql)).rows; expect(o.filter((r) => r.ok === false).map((r) => r.item)).toEqual(expect.arrayContaining([expect.stringContaining("crm_dashboard_stats(p_from timestamp with time zone, p_to timestamp with time zone, p_scope text)")]));
      expect(sql).not.toMatch(/^\s*(insert|update|delete|drop|alter|grant|revoke|truncate|create)\b/im);   // read-only
    } finally { await good.stop(); await old.stop(); }
  }, 120_000);
});
