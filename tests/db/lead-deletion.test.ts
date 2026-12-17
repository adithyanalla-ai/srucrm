import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";
import { normaliseRow } from "../../src/lib/import/schema";

/** 0017: administrator deletion of individual / selected leads — eligibility, protection, atomicity, scope, history reconciliation. */
let db: TestDb, rest: Rest | null = null, admin: string, ana: string, ben: string;
const q = (u: string, sql: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, p)).rows);
const one = async (u: string, sql: string, p: unknown[] = []) => (await q(u, sql, p))[0];
const adm = (sql: string, p: unknown[] = []) => db.admin.query(sql, p).then((r) => r.rows);
const n = async (sql: string, p: unknown[] = []) => (await adm(sql, p))[0].n as number;
let seq = 0;
const mk = async (name: string, o: { test?: boolean; to?: string } = {}) => {
  const r = (await one(admin, "select public.crm_create_manual_lead($1::jsonb, $2) r", [JSON.stringify({ full_name: `${name} ${++seq}`, mobile: `9${String(810000000 + seq).padStart(9, "0")}`, programme: "BCA", consent: true }), o.to ?? null])).r;
  if (o.test) await adm("update public.leads set is_synthetic = true where id=$1", [r.lead_id]);
  return r.lead_id as string;
};
const mkMany = async (name: string, k: number, o: { test?: boolean; to?: string } = {}) => { const out: string[] = []; for (let i = 0; i < k; i++) out.push(await mk(name, o)); return out; };
const preview = async (ids: string[], scope = "PRODUCTION", u = admin) => (await one(u, "select public.crm_lead_delete_preview($1::uuid[],$2) r", [ids, scope])).r;
const del = (ids: string[], o: { scope?: string; phrase?: string; confirm?: boolean; reason?: string | null; u?: string } = {}) =>
  q(o.u ?? admin, "select public.crm_lead_delete_execute($1::uuid[],$2,$3,$4,$5) r", [ids, o.scope ?? "PRODUCTION", o.phrase ?? (ids.length === 1 ? "DELETE LEAD" : "DELETE LEADS"), o.confirm ?? false, o.reason ?? null]).then((x) => x[0].r);
const exists = (ids: string[]) => n("select count(*)::int n from public.leads where id = any($1::uuid[])", [ids]);
const work = (counsellor: string, lead: string, stage = "CONTACTED", when?: string) => q(counsellor, "select public.crm_update_lead(p_lead_id => $1, p_stage => $2, p_call_outcome => 'CONNECTED', p_call_duration => 90, p_note => 'spoke to student', p_follow_up_at => $3, p_follow_up_type => 'PHONE_CALL')", [lead, stage, when ?? new Date(Date.now() + 86_400_000).toISOString()]);
const MAP = { "0": "full_name", "1": "mobile", "2": "email", "3": "programme", "4": "stage", "5": "assignee", "6": "consent", "7": "remarks", "8": "city" };
async function importBatch(k: number, campaign: string, mode: "NONE" | "SINGLE" = "NONE", to?: string) {
  const cells = Array.from({ length: k }, (_, i) => [`${campaign} ${i}`, `9${String(820000000 + ++seq).padStart(9, "0")}`, "", "B.Tech", "", "", "", "", ""]);
  const id = (await one(admin, "select public.crm_import_create_batch($1) as id", [JSON.stringify({ file_name: `${campaign}.csv`, file_type: "csv", file_size: 1, headers: ["Name", "Mobile"] })])).id as string;
  await q(admin, "select public.crm_import_stage_raw($1,$2)", [id, JSON.stringify(cells.map((r, j) => ({ row_no: j + 2, raw: r })))]);
  await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: "Educational Expo", campaign_name: campaign, admission_year: 2027, duplicate_mode: "MATCH", assignment_mode: mode, assign_to: to ?? null, override_capacity: false, consent_confirmed: true, is_test: false })]);
  for (;;) {
    const page = (await one(admin, "select public.crm_import_rows_page($1,0,500,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[];
    if (!page.length) break;
    await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(page.map((r) => ({ row_no: r.row_no, ...normaliseRow(r.raw, MAP) })))]);
  }
  await q(admin, "select public.crm_import_finalize_validation($1)", [id]);
  for (let i = 0; i < 50; i++) if ((await one(admin, "select public.crm_import_process_chunk($1,100) as r", [id])).r.remaining === 0) break;
  return id;
}

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN"); ana = await createUser(db, "Ana Counsellor", "COUNSELLOR", { capacity: 5 }); ben = await createUser(db, "Ben Counsellor", "COUNSELLOR", { capacity: 5 });
  if (hasPostgrest) rest = await startPostgrest(db);
}, 180_000);
afterAll(async () => { await rest?.stop(); await db?.stop(); });

describe("single lead deletion", () => {
  it("an unassigned lead is deleted with every dependent row; neighbours are untouched", async () => {
    const [a, b] = await mkMany("Single Unassigned", 2);
    const r = await del([a], { reason: "entered twice" });
    expect(r).toMatchObject({ deleted: 1, method: "SINGLE" });
    expect(await exists([a])).toBe(0); expect(await exists([b])).toBe(1);
    for (const t of ["lead_enquiries", "lead_assignments", "lead_status_history", "lead_activities", "call_logs", "follow_ups", "lead_notes", "notifications", "consent_records", "duplicate_candidates"])
      expect(await n(`select count(*)::int n from public.${t} where lead_id=$1`, [a]), t).toBe(0);
  });
  it("an assigned lead with a call, follow-up and notification: needs the activity confirmation, then everything (and the counsellor's numbers) goes; the account stays", async () => {
    const id = await mk("Single Assigned", { to: ana });
    await work(ana, id);
    const pv = await preview([id]);
    expect(pv).toMatchObject({ eligible: 1, protected: 0, activity_leads: 1, requires_activity_confirmation: true, unassigned: 0 });
    expect(pv.counsellors_affected).toEqual([{ full_name: "Ana Counsellor", leads: 1 }]);
    expect(pv.will_delete).toMatchObject({ call_logs: 1, follow_ups: 1, assignments: 1 });
    await expect(del([id])).rejects.toMatchObject({ message: expect.stringMatching(/Confirm that this activity may be permanently deleted/) });
    expect(await exists([id])).toBe(1);                                                                  // refused: nothing deleted
    expect(await del([id], { confirm: true })).toMatchObject({ deleted: 1 });
    for (const t of ["lead_assignments", "call_logs", "follow_ups", "lead_notes", "lead_status_history", "notifications"]) expect(await n(`select count(*)::int n from public.${t} where lead_id=$1`, [id]), t).toBe(0);
    expect(await one(admin, "select is_active, is_available from public.user_profiles where id=$1", [ana])).toMatchObject({ is_active: true, is_available: true });
  });
  it("a manually created lead can be deleted; the audit entry holds counts only (no names, numbers or e-mail)", async () => {
    const id = await mk("Audit Probe");
    const name = (await adm("select full_name, mobile from public.leads where id=$1", [id]))[0];
    await del([id], { reason: "created by mistake" });
    const log = (await adm("select action, details::text d from public.audit_logs where action='LEADS_DELETED' order by created_at desc limit 1"))[0];
    expect(log.d).toContain("SINGLE"); expect(log.d).toContain("created by mistake"); expect(log.d).toMatch(/"deleted": 1/);
    expect(log.d).not.toContain(name.full_name); expect(log.d).not.toContain(name.mobile);
    expect((await adm("select actor_id from public.audit_logs where action='LEADS_DELETED' order by created_at desc limit 1"))[0].actor_id).toBe(admin);
  });
});

describe("bulk deletion", () => {
  it("selected leads are deleted; the typed phrase is required; unselected leads stay", async () => {
    const sel = await mkMany("Bulk", 12, { to: ben }); const keep = await mkMany("Bulk Keep", 3, { to: ben });
    await expect(del(sel, { phrase: "delete leads" })).rejects.toMatchObject({ message: expect.stringMatching(/DELETE LEADS/) });
    await expect(del(sel, { phrase: "DELETE LEAD" })).rejects.toMatchObject({ message: expect.stringMatching(/DELETE LEADS/) });
    expect(await exists(sel)).toBe(12);
    const pv = await preview(sel); expect(pv).toMatchObject({ selected: 12, eligible: 12, protected: 0, requires_activity_confirmation: false });
    expect(await del(pv.eligible_ids)).toMatchObject({ deleted: 12, method: "BULK" });
    expect(await exists(sel)).toBe(0); expect(await exists(keep)).toBe(3);
  });
  it("a repeated request is idempotent", async () => {
    const sel = await mkMany("Repeat", 4);
    expect(await del(sel)).toMatchObject({ deleted: 4 });
    expect(await del(sel)).toMatchObject({ deleted: 0, already_deleted: true, already_gone: 4 });
  });
  it("tampered ids: unknown ids are reported, never invented; mixed requests delete only what exists; limits and scope names are validated", async () => {
    const [real] = await mkMany("Tamper", 1); const ghost = "00000000-0000-4000-8000-000000000001";
    const pv = await preview([real, ghost]); expect(pv).toMatchObject({ selected: 2, found: 1, not_found: 1, eligible: 1 });
    expect(await del([real, ghost], { phrase: "DELETE LEADS" })).toMatchObject({ deleted: 1, already_gone: 1 });
    await expect(del([ghost], { scope: "EVERYTHING" })).rejects.toMatchObject({ message: expect.stringMatching(/Unknown data scope/) });
    await expect(q(admin, "select public.crm_lead_delete_execute(array[]::uuid[],'PRODUCTION','DELETE LEADS',false,null)")).rejects.toMatchObject({ message: expect.stringMatching(/Select at least one lead/) });
    await expect(q(admin, "select public.crm_lead_delete_execute($1::uuid[],'PRODUCTION','DELETE LEADS',false,null)", [Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`)])).rejects.toMatchObject({ message: expect.stringMatching(/at most 500/) });
    await expect(q(admin, "select public.crm_lead_delete_execute($1::uuid[],'PRODUCTION','DELETE LEADS',false,null)", [["not-a-uuid"]])).rejects.toBeTruthy();
  });
  it("the whole request fails closed: if one selected lead is protected, nothing is deleted", async () => {
    const ids = await mkMany("Mixed", 4);
    await adm("insert into public.admissions (lead_id, status) values ($1,'VERIFIED')", [ids[2]]);
    await expect(del(ids)).rejects.toMatchObject({ message: expect.stringMatching(/protected or outside the selected data scope/) });
    expect(await exists(ids)).toBe(4);
  });
  it("transaction rollback: a failure part-way through deleting leaves every selected lead in place", async () => {
    const ids = await mkMany("Rollback", 5, { to: ana });
    await adm(`create or replace function public._boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$;
               create trigger trg_boom before delete on public.leads for each row when (old.id = '${ids[3]}') execute function public._boom();`);
    try {
      await expect(del(ids)).rejects.toMatchObject({ message: expect.stringMatching(/boom/) });
      expect(await exists(ids)).toBe(5);
      expect(await n("select count(*)::int n from public.lead_assignments where lead_id = any($1::uuid[])", [ids])).toBe(5);
    } finally { await adm("drop trigger trg_boom on public.leads; drop function public._boom()"); }
    expect(await del(ids)).toMatchObject({ deleted: 5 });
  });
});

describe("protected records", () => {
  it("confirmed admissions and payment / fee records are never deletable (production AND test leads); there is no override", async () => {
    const adm1 = await mk("Admitted"); const paid = await mk("Paid"); const adm2 = await mk("Test Admitted", { test: true });
    await adm("insert into public.admissions (lead_id, status) values ($1,'VERIFIED'), ($2,'PENDING')", [adm1, adm2]);
    await adm("insert into public.applications (lead_id, started_at, fee_status) values ($1, now(), 'VERIFIED')", [paid]);
    const pv = await preview([adm1, paid, adm2], "ALL");
    expect(pv).toMatchObject({ eligible: 0, protected: 3 });
    expect(JSON.stringify(pv.protected_leads)).toMatch(/admission record/); expect(JSON.stringify(pv.protected_leads)).toMatch(/payment/);
    for (const id of [adm1, paid, adm2]) await expect(del([id], { scope: "ALL", confirm: true })).rejects.toMatchObject({ message: expect.stringMatching(/protected/) });
    expect(await exists([adm1, paid, adm2])).toBe(3);
  });
  it("a production lead with an application on file is protected; a test lead with a simulated application is deleted with it", async () => {
    const real = await mk("Applicant"); const fake = await mk("Test Applicant", { test: true });
    await adm("insert into public.applications (lead_id, started_at) values ($1, now()), ($2, now())", [real, fake]);
    expect((await preview([real])).protected).toBe(1);
    expect(await del([fake], { scope: "TEST" })).toMatchObject({ deleted: 1 });
    expect(await n("select count(*)::int n from public.applications where lead_id=$1", [fake])).toBe(0);
    expect(await exists([real])).toBe(1);
  });
  it("fictional test leads with simulated calls and follow-ups are deleted without the production confirmation", async () => {
    const t = await mk("Test Sim", { test: true, to: ana });
    await work(ana, t);
    const pv = await preview([t], "TEST"); expect(pv).toMatchObject({ eligible: 1, requires_activity_confirmation: false, test_leads: 1 });
    expect(await del([t], { scope: "TEST" })).toMatchObject({ deleted: 1 });
    expect(await n("select count(*)::int n from public.call_logs where lead_id=$1", [t])).toBe(0);
  });
  it("the shared (duplicate-review) partner survives and its review flag is recalculated", async () => {
    const [a, b] = await mkMany("Dup", 2);
    await adm("insert into public.duplicate_candidates (lead_id, matched_lead_id, status, reason) values ($1,$2,'OPEN','same mobile')", [a, b]);
    await adm("update public.leads set needs_review = true where id = any($1::uuid[])", [[a, b]]);
    await del([a]);
    expect(await exists([b])).toBe(1);
    expect(await n("select count(*)::int n from public.duplicate_candidates where matched_lead_id=$1 or lead_id=$1", [b])).toBe(0);
    expect((await adm("select needs_review from public.leads where id=$1", [b]))[0].needs_review).toBe(false);
  });
});

describe("authorisation and scope", () => {
  it("counsellors and anonymous callers cannot preview or delete; nobody has direct DELETE access to leads", async () => {
    const id = await mk("Guarded", { to: ana });
    for (const u of [ana, ben]) {
      await expect(q(u, "select public.crm_lead_delete_preview($1::uuid[],'PRODUCTION')", [[id]])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator/) });
      await expect(del([id], { u })).rejects.toMatchObject({ message: expect.stringMatching(/Administrator/) });
      await expect(q(u, "delete from public.leads where id=$1", [id])).rejects.toBeTruthy();
    }
    await expect(q(admin, "delete from public.leads where id=$1", [id])).rejects.toBeTruthy();                // even administrators go through the audited function
    for (const sql of ["select public.crm_lead_delete_preview(array[]::uuid[],'PRODUCTION')", "select public.crm_lead_delete_execute(array[]::uuid[],'PRODUCTION','x',false,null)"]) {
      await expect(db.anon((c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
      await expect(db.service((c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(db.anon((c) => c.query("select public._lead_delete_classify(array[]::uuid[],'ALL')"))).rejects.toMatchObject({ code: "42501" });
    expect(await exists([id])).toBe(1);
  });
  it("cross-scope selection is refused: a test lead cannot be deleted from the production scope (and vice versa); ALL covers both", async () => {
    const prod = await mk("Scope Prod"); const test = await mk("Scope Test", { test: true });
    const pv = await preview([prod, test]); expect(pv).toMatchObject({ eligible: 1, out_of_scope: 1 });
    await expect(del([prod, test])).rejects.toMatchObject({ message: expect.stringMatching(/outside the selected data scope/) });
    await expect(del([prod], { scope: "TEST" })).rejects.toMatchObject({ message: expect.stringMatching(/outside the selected data scope/) });
    expect(await exists([prod, test])).toBe(2);
    expect(await del([prod, test], { scope: "ALL" })).toMatchObject({ deleted: 2 });
  });
});

describe("import history and dashboard reconciliation", () => {
  it("deleting some imported leads keeps the batch, keeps the imported count, and a later batch cleanup does not double count", async () => {
    const b = await importBatch(10, "manual-recon", "SINGLE", ana);
    const leads = (await adm("select id from public.leads where import_batch_id=$1 order by full_name", [b])).map((r) => r.id as string);
    expect(await del(leads.slice(0, 4))).toMatchObject({ deleted: 4 });
    let o = ((await one(admin, "select public.crm_import_batches_overview() r")).r as any[]).find((x) => x.id === b);
    expect(o).toMatchObject({ cleanup_status: "PARTIALLY_CLEANED", created_count: 10, deleted_leads: 4, remaining_leads: 6, leads_now: 6, cleaned_by_name: "Admin One" });
    const pv = (await one(admin, "select public.crm_import_cleanup_preview($1::uuid[]) r", [[b]])).r; expect(pv.totals.eligible_leads).toBe(6);
    await q(admin, "select public.crm_import_cleanup_execute($1::uuid[],'DELETE IMPORTED LEADS',6,0)", [[b]]);
    o = ((await one(admin, "select public.crm_import_batches_overview() r")).r as any[]).find((x) => x.id === b);
    expect(o).toMatchObject({ cleanup_status: "CLEANED_UP", created_count: 10, deleted_leads: 10, remaining_leads: 0 });
    expect(await n("select count(*)::int n from public.import_batches where id=$1", [b])).toBe(1);
  });
  it("deleting every lead of a batch marks it Cleaned Up and a repeated batch cleanup is a no-op", async () => {
    const b = await importBatch(5, "manual-all");
    const leads = (await adm("select id from public.leads where import_batch_id=$1", [b])).map((r) => r.id as string);
    await del(leads);
    const o = ((await one(admin, "select public.crm_import_batches_overview() r")).r as any[]).find((x) => x.id === b);
    expect(o).toMatchObject({ cleanup_status: "CLEANED_UP", deleted_leads: 5, remaining_leads: 0 });
    expect((await one(admin, "select public.crm_import_cleanup_execute($1::uuid[],'DELETE IMPORTED LEADS',0,0) r", [[b]])).r.already_cleaned).toBe(true);
  });
  it("sidebar counts, dashboard totals, team snapshot and the counsellor's own view are recalculated from the database", async () => {
    await adm("update public.user_profiles set is_available = (id = $1) where role='COUNSELLOR'", [ben]);
    const ids = await mkMany("Recount", 8, { to: ben });
    const stats = async (u: string) => (await one(u, "select public.crm_dashboard_stats('2000-01-01','2100-01-01','PRODUCTION') s")).s;
    const nav = async (u: string) => (await one(u, "select public.crm_nav_counts('PRODUCTION') s")).s;
    const snap = async () => ((await one(admin, "select public.crm_team_snapshot('PRODUCTION') s")).s as any[]).find((c) => c.id === ben);
    const before = { a: (await stats(admin)).total_unique, c: (await stats(ben)).total_unique, nb: (await nav(ben)).new_leads, owned: (await snap()).total_assigned };
    await del(ids.slice(0, 5));
    expect((await stats(admin)).total_unique).toBe(before.a - 5); expect((await stats(ben)).total_unique).toBe(before.c - 5);
    expect((await nav(ben)).new_leads).toBe(before.nb - 5); expect((await snap()).total_assigned).toBe(before.owned - 5);
    expect(await q(ben, "select id from public.leads where id = any($1::uuid[])", [ids.slice(0, 5)])).toHaveLength(0);
    expect(await q(ben, "select id from public.leads where id = any($1::uuid[])", [ids.slice(5)])).toHaveLength(3);
    await adm("update public.user_profiles set is_available = true where role='COUNSELLOR'");
  });
  it("equal distribution from migration 0016 and the schema compatibility report still work", async () => {
    const pv = (await one(admin, "select public.crm_distribute_unassigned_preview('PRODUCTION') r")).r; expect(pv).toHaveProperty("eligible_leads");
    const c = (await one(admin, "select public.crm_schema_compat() r")).r; expect(c.ok).toBe(true); expect(c.latest_migration).toBe("0017_manual_and_bulk_lead_deletion.sql");
  });
  it("re-applying 0017 changes no data; verify_0017.sql is read-only and all ok", async () => {
    const { readFileSync } = await import("node:fs");
    const before = await n("select count(*)::int n from public.leads");
    const sql = readFileSync("supabase/migrations/0017_manual_and_bulk_lead_deletion.sql", "utf8"); await db.admin.query(sql); await db.admin.query(sql);
    expect(await n("select count(*)::int n from public.leads")).toBe(before);
    const res = (await db.admin.query(readFileSync("docs/sql/verify_0017.sql", "utf8"))) as unknown as { rows: { ok: boolean; item: string }[] }[];
    const first = (res as any)[0].rows as { ok: boolean; kind: string; item: string }[];
    expect(first.filter((r) => !r.ok), JSON.stringify(first.filter((r) => !r.ok))).toHaveLength(0);
  });
});

describe.skipIf(!hasPostgrest)("PostgREST contract", () => {
  it("named arguments work for admins; counsellors and anonymous callers are refused", async () => {
    await rest!.reload(db);
    const id = await mk("Rest Probe");
    const A = jwt({ sub: admin, role: "authenticated" }), C = jwt({ sub: ana, role: "authenticated" });
    const pv = await rest!.rpc("crm_lead_delete_preview", { p_lead_ids: [id], p_scope: "PRODUCTION" }, A); expect(pv.status).toBe(200); expect(pv.body).toMatchObject({ eligible: 1 });
    expect((await rest!.rpc("crm_lead_delete_preview", { p_lead_ids: [id], p_scope: "PRODUCTION" }, C)).status).toBeGreaterThanOrEqual(400);
    expect((await rest!.rpc("crm_lead_delete_execute", { p_lead_ids: [id], p_scope: "PRODUCTION", p_phrase: "DELETE LEAD", p_confirm_activity: false, p_reason: null }, C)).status).toBeGreaterThanOrEqual(400);
    expect([401, 403]).toContain((await rest!.rpc("crm_lead_delete_preview", { p_lead_ids: [id], p_scope: "PRODUCTION" }, null)).status);
    expect(await exists([id])).toBe(1);
    const ex = await rest!.rpc("crm_lead_delete_execute", { p_lead_ids: [id], p_scope: "PRODUCTION", p_phrase: "DELETE LEAD", p_confirm_activity: false, p_reason: "contract test" }, A);
    expect(ex.status).toBe(200); expect(ex.body).toMatchObject({ deleted: 1 }); expect(await exists([id])).toBe(0);
  });
});
