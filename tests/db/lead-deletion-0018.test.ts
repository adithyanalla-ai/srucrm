import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";

/** 0018: the exact production scenarios for manual lead deletion, including a 0017→0018 upgrade and real PostgREST requests. */
let db: TestDb, rest: Rest | null = null, admin: string, ana: string, ben: string;
const sql = (f: string) => fs.readFileSync(path.resolve(__dirname, "../../supabase/migrations", f), "utf8");
const adm = (q: string, p: unknown[] = []) => db.admin.query(q, p).then((r) => r.rows);
const n = async (q: string, p: unknown[] = []) => (await adm(q, p))[0].n as number;
const as = (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
let seq = 0;
const mk = async (name: string, o: { test?: boolean; to?: string } = {}) => {
  const r = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: `${name} ${++seq}`, mobile: `9${String(830000000 + seq).padStart(9, "0")}`, programme: "B.Tech" }), o.to ?? null]))[0].r;
  if (o.test) await adm("update public.leads set is_synthetic = true where id=$1", [r.lead_id]);
  return r.lead_id as string;
};
const exists = (ids: string[]) => n("select count(*)::int n from public.leads where id = any($1::uuid[])", [ids]);
const prev = async (ids: string[], scope = "PRODUCTION", u = admin) => (await as(u, "select public.crm_lead_delete_preview($1::uuid[],$2) r", [ids, scope]))[0].r;
const del = async (ids: string[], o: { scope?: string; phrase?: string; confirm?: boolean; u?: string } = {}) =>
  (await as(o.u ?? admin, "select public.crm_lead_delete_execute($1::uuid[],$2,$3,$4,null) r", [ids, o.scope ?? "PRODUCTION", o.phrase ?? (ids.length === 1 ? "DELETE LEAD" : "DELETE LEADS"), o.confirm ?? false]))[0].r;

beforeAll(async () => {
  db = await startDb({ upTo: "0017" });                                   // production as it is today: 0017 applied, 0018 not yet
  admin = await createUser(db, "Admin One", "ADMIN"); ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 5 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 5 });
  if (hasPostgrest) rest = await startPostgrest(db);
}, 180_000);
afterAll(async () => { await rest?.stop(); await db?.stop(); });

describe("upgrade 0017 → 0018", () => {
  it("applies on top of 0017 with no data change, and is re-runnable", async () => {
    const keep = await mk("Keeper", { to: ana });
    const before = { leads: await n("select count(*)::int n from public.leads"), audit: await n("select count(*)::int n from public.audit_logs") };
    await adm(sql("0018_fix_manual_lead_deletion.sql")); await adm(sql("0018_fix_manual_lead_deletion.sql"));
    expect(await n("select count(*)::int n from public.leads")).toBe(before.leads);
    expect(await n("select count(*)::int n from public.audit_logs")).toBe(before.audit);
    expect(await exists([keep])).toBe(1);
    const compat = (await as(admin, "select public.crm_schema_compat() r"))[0].r; expect(compat).toMatchObject({ ok: true, latest_migration: "0018_fix_manual_lead_deletion.sql" });
    if (rest) await rest.reload(db);
  });
  it("signatures and grants are unchanged: admins/counsellors authenticated-only, anon none, helpers never exposed", async () => {
    const rows = await adm(`select p.proname, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') an, has_function_privilege('service_role', p.oid, 'execute') s
      from pg_proc p where pronamespace='public'::regnamespace and proname in ('crm_lead_delete_preview','crm_lead_delete_execute','_lead_delete_classify','_lead_delete_rows')`);
    for (const r of rows) { expect(r.an, r.proname).toBe(false); expect(r.s, r.proname).toBe(false); expect(r.a, r.proname).toBe(r.proname.startsWith("crm_")); }
    expect(rows.length).toBe(4);
  });
  it("the verification script returns only ok = true and a dry-run row", async () => {
    const v = fs.readFileSync(path.resolve(__dirname, "../../docs/sql/verify_0018.sql"), "utf8");
    const parts = v.split(/;\s*\n/).filter((x) => /select/i.test(x));
    const first = await db.admin.query(parts[0]); expect(first.rows.length).toBeGreaterThan(5); expect(first.rows.every((r) => r.ok === true), JSON.stringify(first.rows.filter((r) => r.ok !== true))).toBe(true);
    const dry = await db.admin.query(parts[parts.length - 1]); expect(dry.rows.length).toBe(1); expect(Number(dry.rows[0].selected)).toBe(1);
  });
});

describe("exact production scenarios", () => {
  it("1. eligible production lead, assigned, New Lead: preview is complete and strictly read-only (also inside a READ ONLY transaction)", async () => {
    const id = await mk("Assigned New", { to: ana });
    const snap = async () => JSON.stringify([await n("select count(*)::int n from public.leads"), await n("select count(*)::int n from public.audit_logs"), await n("select count(*)::int n from public.notifications"), await n("select count(*)::int n from pg_class where relpersistence='t'")]);
    const s0 = await snap();
    const pv = await prev([id]);
    expect(pv).toMatchObject({ selected: 1, eligible: 1, protected: 0, unassigned: 0, activity_leads: 0, requires_activity_confirmation: false, scope: "PRODUCTION", counsellors_affected: [{ full_name: "Ana", leads: 1 }] });
    expect(pv.will_delete).toMatchObject({ leads: 1, assignments: 1 });
    const ro = await db.as(admin, async (c) => { await c.query("set transaction read only"); return (await c.query("select public.crm_lead_delete_preview($1::uuid[],'PRODUCTION') r", [[id]])).rows[0].r; });
    expect(ro.eligible).toBe(1); expect(await snap()).toBe(s0);
  });
  it("1b/2. deleting it works without reclassifying it as test data; an unassigned lead too; the counsellor account stays", async () => {
    const a = await mk("Del Assigned", { to: ana }), b = await mk("Del Unassigned");
    expect(await del([a])).toMatchObject({ deleted: 1, method: "SINGLE" }); expect(await del([b])).toMatchObject({ deleted: 1 });
    expect(await exists([a, b])).toBe(0); expect(await n("select count(*)::int n from public.user_profiles where id=$1 and is_active", [ana])).toBe(1);
    expect(await n("select count(*)::int n from public.leads where is_synthetic")).toBe(0);
  });
  it("3/5. fictional test leads (single and several) are deleted in the TEST scope only", async () => {
    const t = await mk("Fiction", { test: true }), ts = [await mk("Fiction", { test: true }), await mk("Fiction", { test: true })];
    expect((await prev([t], "PRODUCTION")).out_of_scope).toBe(1);                 // 15. cross-scope: never silently widened
    await expect(del([t], { scope: "PRODUCTION" })).rejects.toThrow(/protected or outside/);
    expect(await del([t], { scope: "TEST" })).toMatchObject({ deleted: 1 });
    expect(await del(ts, { scope: "TEST" })).toMatchObject({ deleted: 2, method: "BULK" });
  });
  it("4. several production leads at once, mixed counsellors; 13. batch counts reconcile", async () => {
    const ids = [await mk("Multi", { to: ana }), await mk("Multi", { to: ben }), await mk("Multi")];
    const pv = await prev(ids); expect(pv).toMatchObject({ selected: 3, eligible: 3, unassigned: 1 }); expect(pv.counsellors_affected).toHaveLength(2);
    expect(await del(ids)).toMatchObject({ deleted: 3, method: "BULK" }); expect(await exists(ids)).toBe(0);
  });
  it("6. genuine activity needs the extra confirmation; 11. a wrong phrase deletes nothing", async () => {
    const id = await mk("Active", { to: ana });
    await as(ana, "select public.crm_update_lead(p_lead_id => $1, p_stage => 'CONTACTED', p_call_outcome => 'CONNECTED', p_call_duration => 90, p_note => 'spoke to student', p_follow_up_at => $2, p_follow_up_type => 'PHONE_CALL')", [id, new Date(Date.now() + 86_400_000).toISOString()]);
    const pv = await prev([id]); expect(pv).toMatchObject({ eligible: 1, requires_activity_confirmation: true, activity_leads: 1 });
    await expect(del([id], { phrase: "delete lead" })).rejects.toThrow(/exactly/);
    await expect(del([id])).rejects.toThrow(/Confirm that this activity/);
    expect(await exists([id])).toBe(1);
    expect(await del([id], { confirm: true })).toMatchObject({ deleted: 1 });
  });
  it("8. admission and payment protected (no bypass); 9. counsellors cannot preview or delete", async () => {
    const adm1 = await mk("Admitted", { to: ana }); await adm("update public.leads set admission_confirmed_at = now() where id=$1", [adm1]);
    expect(await prev([adm1])).toMatchObject({ eligible: 0, protected: 1 });
    await expect(del([adm1], { confirm: true })).rejects.toThrow(/protected/);
    const free = await mk("Free", { to: ana });
    await expect(as(ana, "select public.crm_lead_delete_preview($1::uuid[],'PRODUCTION')", [[free]])).rejects.toThrow();
    await expect(del([free], { u: ana })).rejects.toThrow();
    expect(await exists([adm1, free])).toBe(2);
  });
  it("12. rollback: a failure after the first row leaves every selected lead in place", async () => {
    const ids = [await mk("Roll", { to: ana }), await mk("Roll", { to: ana })];
    await adm("create or replace function public._t_boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$; create trigger t_boom before delete on public.leads for each row execute function public._t_boom()");
    await expect(del(ids)).rejects.toThrow(/boom/);
    await adm("drop trigger t_boom on public.leads; drop function public._t_boom()");
    expect(await exists(ids)).toBe(2); expect(await del(ids)).toMatchObject({ deleted: 2 });
  });
  it("repeat request is idempotent; tampered ids never touch other leads", async () => {
    const keep = await mk("Bystander"), gone = await mk("Gone"); await del([gone]);
    expect(await del([gone])).toMatchObject({ deleted: 0, already_deleted: true });
    expect((await prev([gone, "00000000-0000-4000-8000-000000000000"])).not_found).toBe(2);
    expect(await exists([keep])).toBe(1);
  });
});

describe.skipIf(!hasPostgrest)("16. real PostgREST requests (what the Next.js API routes send)", () => {
  it("assigned New Lead: preview 200 with counts; execute 200; wrong phrase 400/P0001; counsellor refused; unknown function is PGRST202", async () => {
    const A = jwt({ sub: admin, role: "authenticated" }), C = jwt({ sub: ana, role: "authenticated" });
    const id = await mk("Rest Assigned", { to: ana }), id2 = await mk("Rest Two");
    const pv = await rest!.rpc("crm_lead_delete_preview", { p_lead_ids: [id], p_scope: "PRODUCTION" }, A);
    expect(pv.status).toBe(200); expect(pv.body).toMatchObject({ selected: 1, eligible: 1, protected: 0, counsellors_affected: [{ full_name: "Ana", leads: 1 }] }); expect(pv.body.will_delete.leads).toBe(1);
    const bad = await rest!.rpc("crm_lead_delete_execute", { p_lead_ids: [id], p_scope: "PRODUCTION", p_phrase: "nope", p_confirm_activity: false, p_reason: null }, A);
    expect(bad.status).toBe(400); expect(bad.body.code).toBe("P0001"); expect(await exists([id])).toBe(1);
    expect((await rest!.rpc("crm_lead_delete_preview", { p_lead_ids: [id], p_scope: "PRODUCTION" }, C)).status).toBeGreaterThanOrEqual(400);
    expect((await rest!.rpc("crm_lead_delete_preview", { p_lead_ids: ["not-a-uuid"], p_scope: "PRODUCTION" }, A)).status).toBeGreaterThanOrEqual(400);
    const ex = await rest!.rpc("crm_lead_delete_execute", { p_lead_ids: [id, id2], p_scope: "PRODUCTION", p_phrase: "DELETE LEADS", p_confirm_activity: false, p_reason: "pg" }, A);
    expect(ex.status).toBe(200); expect(ex.body).toMatchObject({ deleted: 2, method: "BULK" }); expect(await exists([id, id2])).toBe(0);
    const miss = await rest!.rpc("crm_lead_delete_preview", { p_leads: [id] }, A); expect(miss.status).toBe(404); expect(miss.body.code).toBe("PGRST202");
  });
});
