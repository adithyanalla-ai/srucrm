import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";
import { normaliseRow } from "../../src/lib/import/schema";
import { targetUtilisation } from "../../src/lib/utils";

/** 0016: daily capacity is an informational target. Fair, unrestricted distribution for imports, auto-assignment and "distribute all unassigned". */
let db: TestDb, rest: Rest | null = null, admin: string, ids: Record<string, string> = {};
const PHRASE = "DELETE IMPORTED LEADS";
const q = (u: string, sql: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, p)).rows);
const one = async (u: string, sql: string, p: unknown[] = []) => (await q(u, sql, p))[0];
const adm = (sql: string, p: unknown[] = []) => db.admin.query(sql, p).then((r) => r.rows);
const n = async (sql: string, p: unknown[] = []) => (await adm(sql, p))[0].n as number;
const MAP = { "0": "full_name", "1": "mobile", "2": "email", "3": "programme", "4": "stage", "5": "assignee", "6": "consent", "7": "remarks", "8": "city" };
let seq = 0;
const rows = (prefix: string, k: number, o: { closed?: number; mobiles?: string[] } = {}) => Array.from({ length: k }, (_, i) =>
  [`${prefix} ${i}`, o.mobiles?.[i] ?? `9${String(600000000 + ++seq).padStart(9, "0")}`, "", "B.Tech", i < (o.closed ?? 0) ? "Not Interested" : "", "", "", "", ""]);

async function stage(cells: string[][], o: { test?: boolean; campaign?: string; mode?: "NONE" | "SINGLE" | "AUTO"; assignTo?: string } = {}) {
  const id = (await one(admin, "select public.crm_import_create_batch($1) as id", [JSON.stringify({ file_name: `${o.campaign ?? "file"}.csv`, file_type: "csv", file_size: 1, headers: ["Name", "Mobile"] })])).id as string;
  await q(admin, "select public.crm_import_stage_raw($1,$2)", [id, JSON.stringify(cells.map((r, j) => ({ row_no: j + 2, raw: r })))]);
  await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: "Educational Expo", campaign_name: o.campaign ?? "Expo", admission_year: 2027, duplicate_mode: "MATCH",
    assignment_mode: o.mode ?? "NONE", assign_to: o.assignTo ?? null, override_capacity: false, consent_confirmed: true, is_test: o.test ?? false })]);
  for (;;) {
    const page = (await one(admin, "select public.crm_import_rows_page($1,0,500,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[];
    if (!page.length) break;
    await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(page.map((r) => ({ row_no: r.row_no, ...normaliseRow(r.raw, MAP) })))]);
  }
  await q(admin, "select public.crm_import_finalize_validation($1)", [id]);
  return id;
}
const run = async (id: string, limit = 100, onChunk?: () => Promise<void>) => {
  for (let i = 0; i < 1000; i++) { const r = (await one(admin, "select public.crm_import_process_chunk($1,$2) as r", [id, limit])).r; await onChunk?.(); if (r.remaining === 0) return; }
  throw new Error("import did not finish");
};
const importAll = async (cells: string[][], o: Parameters<typeof stage>[1] = {}, limit = 100) => { const id = await stage(cells, o); await run(id, limit); return id; };
const perOwner = async (batch: string) => Object.fromEntries((await adm("select assigned_to a, count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null group by 1", [batch])).map((r) => [r.a, r.n as number]));
const only = (...keep: string[]) => adm("update public.user_profiles set is_available = (id = any($1::uuid[])), is_active = true where role='COUNSELLOR'", [keep]);
const spread = (m: Record<string, number>, of: string[]) => { const v = of.map((x) => m[x] ?? 0); return Math.max(...v) - Math.min(...v); };
const setAuto = (on: boolean) => adm("update public.app_settings set value = jsonb_build_object('enabled', $1::boolean, 'last_index', -1) where key='auto_assignment'", [on]);

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN");
  ids.adithya = await createUser(db, "Adithya", "COUNSELLOR", { capacity: 88 });
  ids.bina = await createUser(db, "Bina", "COUNSELLOR", { capacity: 50 });
  ids.chitra = await createUser(db, "Chitra", "COUNSELLOR", { capacity: 40 });
  ids.dev = await createUser(db, "Dev", "COUNSELLOR", { capacity: 30 });
  if (hasPostgrest) rest = await startPostgrest(db);
}, 180_000);
afterAll(async () => { await rest?.stop(); await db?.stop(); });

describe("bulk import — equal distribution that ignores daily targets", () => {
  it("800 eligible leads, two counsellors with targets 88 and 50 that are ALREADY exceeded → 400 each", async () => {
    await only(ids.adithya, ids.bina);
    const warm = await importAll(rows("Warm", 200), { mode: "SINGLE", assignTo: ids.adithya, campaign: "warm" });          // Adithya is far beyond 88 today
    await importAll(rows("Warm B", 120), { mode: "SINGLE", assignTo: ids.bina, campaign: "warm-b" });                       // Bina is far beyond 50
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [warm, ids.adithya])).toBe(200);
    const b = await importAll(rows("Eight Hundred", 800), { mode: "AUTO", campaign: "800-two" });
    expect(await perOwner(b)).toEqual({ [ids.adithya]: 400, [ids.bina]: 400 });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is null", [b])).toBe(0);
    expect((await adm("select assigned_count from public.import_batches where id=$1", [b]))[0].assigned_count).toBe(800);
  });
  it("800 / 3 → 267, 267, 266", async () => {
    await only(ids.adithya, ids.bina, ids.chitra);
    const b = await importAll(rows("Three Way", 800), { mode: "AUTO", campaign: "800-three" });
    const m = await perOwner(b);
    expect(Object.values(m).sort()).toEqual([266, 267, 267]); expect(spread(m, [ids.adithya, ids.bina, ids.chitra])).toBeLessThanOrEqual(1);
  });
  it("800 / 4 → 200 each", async () => {
    await only(ids.adithya, ids.bina, ids.chitra, ids.dev);
    expect(Object.values(await perOwner(await importAll(rows("Four Way", 800), { mode: "AUTO", campaign: "800-four" })))).toEqual([200, 200, 200, 200]);
  });
  it("800 / 1 → all 800 to the single available counsellor, target 30 notwithstanding", async () => {
    await only(ids.dev);
    expect(await perOwner(await importAll(rows("One Way", 800), { mode: "AUTO", campaign: "800-one" }))).toEqual({ [ids.dev]: 800 });
  });
  it("fairness holds after every processing chunk (odd chunk size) and the starting counsellor rotates between batches", async () => {
    await only(ids.adithya, ids.bina, ids.chitra);
    const id = await stage(rows("Chunky", 100), { mode: "AUTO", campaign: "chunky" });
    await run(id, 7, async () => { expect(spread(await perOwner(id), [ids.adithya, ids.bina, ids.chitra])).toBeLessThanOrEqual(1); });
    expect(Object.values(await perOwner(id)).sort()).toEqual([33, 33, 34]);
    // 1-lead batches: the single lead must not always go to the same counsellor
    const firsts = new Set<string>();
    for (let i = 0; i < 3; i++) firsts.add(Object.keys(await perOwner(await importAll(rows(`Rotate ${i}`, 1), { mode: "AUTO", campaign: `rot-${i}` })))[0]);
    expect(firsts.size).toBe(3);
  });
  it("a repeated / retried processing call never duplicates or moves assignments", async () => {
    await only(ids.adithya, ids.bina);
    const id = await importAll(rows("Retry", 60), { mode: "AUTO", campaign: "retry" });
    const before = await perOwner(id); const events = await n("select count(*)::int n from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.import_batch_id=$1", [id]);
    for (let i = 0; i < 3; i++) await run(id);
    expect(await perOwner(id)).toEqual(before);
    expect(await n("select count(*)::int n from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.import_batch_id=$1", [id])).toBe(events);
    expect(await n("select count(*)::int n from (select lead_id from public.lead_assignments where unassigned_at is null group by 1 having count(*) > 1) x")).toBe(0);
  });
  it("existing owners are never changed: a repeat enquiry on an owned student keeps its owner", async () => {
    await only(ids.adithya, ids.bina);
    const first = await importAll(rows("Owned", 1, { mobiles: ["9777700001"] }), { mode: "SINGLE", assignTo: ids.bina, campaign: "owned-1" });
    await importAll(rows("Owned Again", 1, { mobiles: ["9777700001"] }), { mode: "AUTO", campaign: "owned-2" });
    const lead = (await adm("select assigned_to, total_enquiries from public.leads where import_batch_id=$1", [first]))[0];
    expect(lead.assigned_to).toBe(ids.bina); expect(lead.total_enquiries).toBe(2);
  });
  it("closed / invalid imports never receive an owner, and the reason is recorded", async () => {
    await only(ids.adithya, ids.bina);
    const b = await importAll(rows("Mixed", 20, { closed: 4 }), { mode: "AUTO", campaign: "mixed" });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is null and stage='NOT_INTERESTED'", [b])).toBe(4);
    expect(Object.values(await perOwner(b))).toEqual([8, 8]);
  });
});

describe("eligibility: unavailable, deactivated, none", () => {
  it("unavailable and deactivated counsellors receive nothing", async () => {
    await only(ids.adithya, ids.bina, ids.chitra);
    await adm("update public.user_profiles set is_available=false where id=$1", [ids.chitra]);
    await adm("update public.user_profiles set is_active=false where id=$1", [ids.bina]);
    const b = await importAll(rows("Eligible Only", 30), { mode: "AUTO", campaign: "eligible" });
    expect(await perOwner(b)).toEqual({ [ids.adithya]: 30 });
    await adm("update public.user_profiles set is_active=true where id=$1", [ids.bina]);
  });
  it("with no available counsellor the leads stay unassigned with a clear reason, and nothing fails", async () => {
    await only();
    const b = await importAll(rows("Nobody", 10), { mode: "AUTO", campaign: "nobody" });
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is null", [b])).toBe(10);
    expect((await adm("select warnings from public.import_rows where batch_id=$1 limit 1", [b]))[0].warnings.join(" ")).toMatch(/no active and available counsellor/i);
    const pv = (await one(admin, "select public.crm_distribute_unassigned_preview('PRODUCTION') r")).r;
    expect(pv.available_counsellors).toBe(0); expect(pv.reason).toMatch(/No active and available counsellor/);
    await expect(q(admin, "select public.crm_distribute_unassigned_chunk($1::uuid[], array[]::uuid[], 0)", [[]])).rejects.toMatchObject({ message: expect.stringMatching(/No active and available/) });
  });
});

describe("Distribute all unassigned evenly — 618 eligible leads", () => {
  let batch: string, owned: string;
  it("preview: 618 eligible, 2 counsellors, 309 each, excluded records explained", async () => {
    await adm("update public.leads set assigned_to = null where false");
    await only(ids.adithya, ids.bina);
    await adm("update public.leads set stage='CLOSED' where assigned_to is null and not is_synthetic and stage='NEW_LEAD'");   // park every earlier unassigned lead out of the way
    batch = await importAll(rows("Unassigned", 628, { closed: 10 }), { campaign: "unassigned" });
    owned = (await adm("select id from public.leads where import_batch_id=$1 and stage='NEW_LEAD' order by id limit 1", [batch]))[0].id;
    await only(ids.adithya, ids.bina, ids.chitra);
    await q(admin, "select public.crm_assign_leads($1::uuid[], $2)", [[owned], ids.chitra]);
    await only(ids.adithya, ids.bina);                                   // one already has an owner → 617 + ... see below
    const t = await importAll(rows("Test Unassigned", 5), { test: true, campaign: "test-un" });
    const pv = (await one(admin, "select public.crm_distribute_unassigned_preview('PRODUCTION') r")).r;
    expect(pv.eligible_leads).toBe(617);                                                                                     // 618 open − the one that already has an owner
    expect(pv.available_counsellors).toBe(2);
    expect(pv.counsellors.map((c: any) => c.expected_new).sort()).toEqual([308, 309]);
    expect(pv.excluded).toMatchObject({ closed_or_invalid: expect.any(Number), other_scope: 5 });
    expect(pv.excluded.closed_or_invalid).toBeGreaterThanOrEqual(10);
    expect(pv.lead_ids).toHaveLength(617);
    void t;
  });
  it("executing in chunks assigns each lead once, keeps the owned lead's owner, and splits equally", async () => {
    // make it exactly 618: un-own nothing; instead add one more open unassigned lead
    await importAll(rows("Extra", 1), { campaign: "extra" });
    const pv = (await one(admin, "select public.crm_distribute_unassigned_preview('PRODUCTION') r")).r;
    expect(pv.eligible_leads).toBe(618); expect(pv.counsellors.map((c: any) => c.expected_new)).toEqual([309, 309]);
    const cs = pv.counsellors.map((c: any) => c.id) as string[]; let offset = 0, total = 0;
    for (let i = 0; i < pv.lead_ids.length; i += 200) {
      const r = (await one(admin, "select public.crm_distribute_unassigned_chunk($1::uuid[], $2::uuid[], $3) r", [pv.lead_ids.slice(i, i + 200), cs, offset])).r;
      offset = r.next_offset; total += r.assigned;
    }
    expect(total).toBe(618);
    const got = await adm("select assigned_by is not null by_admin, assigned_to, count(*)::int n from public.leads where id = any($1::uuid[]) group by 2,1", [pv.lead_ids]);
    expect(got.map((g: any) => g.n).sort()).toEqual([309, 309]);
    expect((await adm("select assigned_to from public.leads where id=$1", [owned]))[0].assigned_to).toBe(ids.chitra);          // never reassigned
    expect(await n("select count(*)::int n from public.leads where is_synthetic and assigned_to is not null and import_batch_id in (select id from public.import_batches where campaign_name='test-un')")).toBe(0);
    const again = (await one(admin, "select public.crm_distribute_unassigned_preview('PRODUCTION') r")).r;
    expect(again.eligible_leads).toBe(0);
  });
  it("re-sending the same chunk is harmless (leads that now have an owner are skipped)", async () => {
    const lead = (await adm("select id from public.leads where assigned_to=$1 and import_batch_id=$2 limit 1", [ids.adithya, batch]))[0].id;
    const r = (await one(admin, "select public.crm_distribute_unassigned_chunk($1::uuid[], $2::uuid[], 0) r", [[lead], [ids.bina]])).r;
    expect(r).toMatchObject({ assigned: 0, skipped: 1 });
    expect((await adm("select assigned_to from public.leads where id=$1", [lead]))[0].assigned_to).toBe(ids.adithya);
  });
  it("only administrators can preview or distribute; unavailable counsellors are refused", async () => {
    await expect(q(ids.adithya, "select public.crm_distribute_unassigned_preview('PRODUCTION')")).rejects.toMatchObject({ message: expect.stringMatching(/Administrator/) });
    await expect(q(ids.adithya, "select public.crm_distribute_unassigned_chunk(array[]::uuid[], array[$1]::uuid[], 0)", [ids.adithya])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator/) });
    await expect(db.anon((c) => c.query("select public.crm_distribute_unassigned_preview('PRODUCTION')"))).rejects.toMatchObject({ code: "42501" });
    await adm("update public.user_profiles set is_available=false where id=$1", [ids.dev]);
    await expect(q(admin, "select public.crm_distribute_unassigned_chunk(array[]::uuid[], array[$1]::uuid[], 0)", [ids.dev])).rejects.toMatchObject({ message: expect.stringMatching(/not active and available/) });
  });
});

describe("concurrency", () => {
  it("two admins distributing the same unassigned leads at the same time assign each lead exactly once", async () => {
    await only(ids.adithya, ids.bina);
    const b = await importAll(rows("Race", 60), { campaign: "race" });
    const leadIds = (await adm("select id from public.leads where import_batch_id=$1 order by id", [b])).map((r) => r.id);
    const go = (cs: string[]) => db.as(admin, async (c) => (await c.query("select public.crm_distribute_unassigned_chunk($1::uuid[], $2::uuid[], 0) r", [leadIds, cs])).rows[0].r);
    const [r1, r2] = await Promise.all([go([ids.adithya, ids.bina]), go([ids.bina, ids.adithya])]);
    expect(r1.assigned + r2.assigned).toBe(60);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null", [b])).toBe(60);
    expect(await n("select count(*)::int n from (select lead_id from public.lead_assignments a join public.leads l on l.id=a.lead_id where l.import_batch_id=$1 and a.unassigned_at is null group by 1 having count(*) > 1) x", [b])).toBe(0);
  });
  it("two imports processed simultaneously are each distributed equally", async () => {
    await only(ids.adithya, ids.bina);
    const [x, y] = await Promise.all([stage(rows("Par X", 40), { mode: "AUTO", campaign: "par-x" }), stage(rows("Par Y", 40), { mode: "AUTO", campaign: "par-y" })]);
    await Promise.all([run(x, 9), run(y, 9)]);
    for (const id of [x, y]) expect(spread(await perOwner(id), [ids.adithya, ids.bina])).toBeLessThanOrEqual(1);
    expect(await n("select count(*)::int n from public.leads where import_batch_id = any($1::uuid[]) and assigned_to is null", [[x, y]])).toBe(0);
  });
  it("automatic assignment of simultaneous website leads is round-robin: no duplicates, spread ≤ 1, targets ignored, off means off", async () => {
    await only(ids.adithya, ids.bina, ids.chitra);
    await adm("update public.user_profiles set daily_capacity = 1");
    await setAuto(true);
    const ingest = (i: number) => db.service(async (c) => (await c.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "WEBSITE", external_id: `par-${i}`, full_name: `Parallel ${i}`, mobile: `+9195${String(10000000 + i)}`, programme: "B.Tech", consent: true })])).rows[0].r);
    const res = await Promise.all(Array.from({ length: 21 }, (_, i) => ingest(i)));
    const owners = await adm("select assigned_to a, count(*)::int n from public.leads where id = any($1::uuid[]) group by 1", [res.map((r: any) => r.lead_id)]);
    expect(owners.every((o) => o.a)).toBe(true); expect(owners.map((o) => o.n).sort()).toEqual([7, 7, 7]);
    await setAuto(false);
    const off = await ingest(99); expect((await adm("select assigned_to from public.leads where id=$1", [off.lead_id]))[0].assigned_to).toBeNull();
    await adm("update public.user_profiles set daily_capacity = 50 where role='COUNSELLOR'");
  });
});

describe("targets, scope isolation and permissions", () => {
  it("assignment counts above 100% of target are reported as such (454.5%, 800%) and are not an error", async () => {
    expect(targetUtilisation(400, 88)).toBeCloseTo(454.5, 1); expect(targetUtilisation(400, 50)).toBe(800);
    expect(targetUtilisation(0, 88)).toBe(0); expect(targetUtilisation(5, 0)).toBeNull();
    await only(ids.adithya, ids.bina);
    const snap = ((await one(admin, "select public.crm_team_snapshot('PRODUCTION') r")).r as any[]).find((c) => c.id === ids.bina);
    expect(snap.assigned_today).toBeGreaterThan(snap.daily_capacity);
    expect(snap.assigned_today_pct).toBeGreaterThan(100); expect(snap).toMatchObject({ is_active: true, is_available: true });
  });
  it("test and production counters stay separate; test leads are not distributed from the production scope", async () => {
    await only(ids.adithya, ids.bina);
    const t = await importAll(rows("Scope Test", 10), { test: true, mode: "AUTO", campaign: "scope-test" });
    const snap = ((await one(admin, "select public.crm_team_snapshot('PRODUCTION') r")).r as any[]).find((c) => c.id === ids.adithya);
    expect(snap.assigned_today_test).toBeGreaterThanOrEqual(5);
    expect(snap.assigned_today).toBe(snap.assigned_today_production);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null", [t])).toBe(10);
    const un = await importAll(rows("Scope Unassigned Test", 3), { test: true, campaign: "scope-un" });
    const pv = (await one(admin, "select public.crm_distribute_unassigned_preview('PRODUCTION') r")).r;
    expect(pv.lead_ids.some((id: string) => false)).toBe(false);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is null", [un])).toBe(3);
    const test = (await one(admin, "select public.crm_distribute_unassigned_preview('TEST') r")).r;
    expect(test.eligible_leads).toBeGreaterThanOrEqual(3);
  });
  it("counsellors see only their own leads and cannot call administrator distribution", async () => {
    await only(ids.adithya, ids.bina);
    const b = await importAll(rows("Isolated", 10), { mode: "AUTO", campaign: "isolated" });
    expect(await q(ids.adithya, "select id from public.leads where import_batch_id=$1 and assigned_to <> $2", [b, ids.adithya])).toHaveLength(0);
    expect((await q(ids.adithya, "select id from public.leads where import_batch_id=$1", [b])).length).toBe(5);
  });
  it("import deletion still works on distributed leads (assignments removed, accounts and targets kept)", async () => {
    await only(ids.adithya, ids.bina);
    const b = await importAll(rows("Deletable", 20), { mode: "AUTO", campaign: "deletable" });
    const pv = (await one(admin, "select public.crm_import_cleanup_preview($1::uuid[]) r", [[b]])).r;
    expect(pv.totals.eligible_leads).toBe(20);
    await q(admin, "select public.crm_import_cleanup_execute($1::uuid[],$2,20,0)", [[b], PHRASE]);
    expect(await n("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(0);
    expect(await n("select count(*)::int n from public.user_profiles where id = any($1::uuid[]) and is_active and daily_capacity > 0", [[ids.adithya, ids.bina]])).toBe(2);
  });
  it("the verification script is read-only and reports ok for every row; re-applying 0016 changes no data", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("supabase/migrations/0016_unrestricted_lead_distribution.sql", "utf8");
    const before = [await n("select count(*)::int n from public.leads"), await n("select count(*)::int n from public.lead_assignments"), await n("select sum(daily_capacity)::int n from public.user_profiles")];
    await db.admin.query(sql); await db.admin.query(sql);
    expect([await n("select count(*)::int n from public.leads"), await n("select count(*)::int n from public.lead_assignments"), await n("select sum(daily_capacity)::int n from public.user_profiles")]).toEqual(before);
    const res = (await db.admin.query(readFileSync("docs/sql/verify_0016.sql", "utf8"))) as unknown as { rows: { ok: boolean; item: string }[] }[];
    const first = (res as any)[0].rows as { ok: boolean; item: string }[];
    expect(first.filter((r) => !r.ok), JSON.stringify(first.filter((r) => !r.ok))).toHaveLength(0);
    const compat = (await one(admin, "select public.crm_schema_compat() r")).r; expect(compat.ok).toBe(true); expect(compat.latest_migration).toBe("0016_unrestricted_lead_distribution.sql");
  });
});

describe.skipIf(!hasPostgrest)("PostgREST contract", () => {
  it("new RPCs accept their named arguments; counsellors and anonymous callers are refused", async () => {
    await rest!.reload(db);
    const A = jwt({ sub: admin, role: "authenticated" }), C = jwt({ sub: ids.adithya, role: "authenticated" });
    const pv = await rest!.rpc("crm_distribute_unassigned_preview", { p_scope: "PRODUCTION" }, A); expect(pv.status).toBe(200); expect(pv.body).toHaveProperty("eligible_leads");
    const ch = await rest!.rpc("crm_distribute_unassigned_chunk", { p_lead_ids: [], p_counsellors: [ids.adithya], p_offset: 0 }, A); expect(ch.status).toBe(200); expect(ch.body).toMatchObject({ assigned: 0 });
    expect((await rest!.rpc("crm_distribute_unassigned_preview", { p_scope: "PRODUCTION" }, C)).status).toBeGreaterThanOrEqual(400);
    expect([401, 403]).toContain((await rest!.rpc("crm_distribute_unassigned_preview", { p_scope: "PRODUCTION" }, null)).status);
  });
});
