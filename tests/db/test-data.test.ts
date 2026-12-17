import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { normaliseRow } from "../../src/lib/import/schema";

/**
 * Lead-assignment capacity, dashboard accuracy, test-data flag/isolation, cleanup safety and end-to-end CRM workflows.
 * Everything runs through real roles (authenticated admin / counsellor, anon, service_role) against the real migrations.
 */
let db: TestDb, admin: string, adithya: string;
const q = (u: string, sql: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, p)).rows);
const one = async (u: string, sql: string, p: unknown[] = []) => (await q(u, sql, p))[0];
const adm = (sql: string, p: unknown[] = []) => db.admin.query(sql, p).then((r) => r.rows);
const MAP = { "0": "full_name", "1": "mobile", "2": "email", "3": "programme", "4": "stage", "5": "assignee", "6": "consent", "7": "remarks", "8": "city" };
const ALL = ["2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z"];
type Opt = { amode?: string; assignTo?: string | null; override?: boolean; test?: boolean; source?: string };

async function stageBatch(cells: string[][], o: Opt = {}) {
  const id = (await one(admin, "select public.crm_import_create_batch($1) as id", [JSON.stringify({ file_name: "leads.csv", file_type: "csv", file_size: 1, headers: ["Name", "Mobile"] })])).id as string;
  for (let i = 0; i < cells.length; i += 1000) await q(admin, "select public.crm_import_stage_raw($1,$2)", [id, JSON.stringify(cells.slice(i, i + 1000).map((r, j) => ({ row_no: i + j + 2, raw: r })))]);
  await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: o.source ?? "Educational Expo", campaign_name: "Test Expo", admission_year: 2027, duplicate_mode: "MATCH", assignment_mode: o.amode ?? "NONE", assign_to: o.assignTo ?? null, consent_confirmed: true, is_test: o.test ?? false, override_capacity: o.override ?? false })]);
  return id;
}
async function validateAndRun(id: string) {
  for (;;) {
    const rows = (await one(admin, "select public.crm_import_rows_page($1,0,500,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[];
    if (!rows.length) break;
    await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(rows.map((r) => ({ row_no: r.row_no, ...normaliseRow(r.raw, MAP) })))]);
  }
  await q(admin, "select public.crm_import_finalize_validation($1)", [id]);
  for (let i = 0; i < 400; i++) { const r = (await one(admin, "select public.crm_import_process_chunk($1,100) as r", [id])).r; if (r.remaining === 0) return r; }
  throw new Error("import did not finish");
}
const student = (prefix: string, i: number, extra: Partial<Record<number, string>> = {}) => { const r = [`${prefix} ${i}`, `9${String(200000000 + i + prefix.length * 1000000).padStart(9, "0")}`, "", "B.Tech", "", "", "", "", ""]; for (const [k, v] of Object.entries(extra)) r[Number(k)] = v!; return r; };
const stats = async (scope?: string, user = admin) => (await one(user, scope ? "select public.crm_dashboard_stats($1,$2,$3) s" : "select public.crm_dashboard_stats($1,$2) s", scope ? [...ALL, scope] : ALL)).s as Record<string, any>;
async function updateLead(user: string, lead: string, version: number, args: Record<string, unknown>) {
  const names = Object.keys(args); const casts: Record<string, string> = { p_stage: "::public.lead_stage", p_call_outcome: "::public.call_outcome", p_follow_up_at: "::timestamptz" };
  return one(user, `select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, ${names.map((k, i) => `${k} => $${i + 3}${casts[k] ?? ""}`).join(", ")}) r`, [lead, version, ...names.map((k) => args[k])]);
}

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN");
  adithya = await createUser(db, "Adithya", "COUNSELLOR", { capacity: 50 });
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("TASK 1 — assignment ignores daily targets (0016: targets are informational)", () => {
  let big: string;
  it("importing 400 leads with ONE available counsellor (target 50) and AUTO assigns every open lead; only the closed ones stay unassigned", async () => {
    const rows = Array.from({ length: 400 }, (_, i) => student("Cap Student", i, i % 16 === 0 ? { 4: "Not Interested" } : i % 4 === 1 ? { 4: "Contacted" } : i % 9 === 2 ? { 4: "Interested" } : {}));
    big = await validateAndRun(await stageBatch(rows, { amode: "AUTO" })).then(() => adm("select id from public.import_batches order by created_at desc limit 1")).then((r) => r[0].id);
    const b = (await adm("select * from public.import_batches where id=$1", [big]))[0];
    expect(b).toMatchObject({ status: "COMPLETED", created_count: 400, assigned_count: 375 });
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [big, adithya]))[0].n).toBe(375);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is null and stage='NOT_INTERESTED'", [big]))[0].n).toBe(25);
    expect((await adm("select warnings from public.import_rows where batch_id=$1 and assigned=false limit 1", [big]))[0].warnings.join(" ")).toMatch(/closed or invalid/);
  });
  it("a second AUTO import the same day is assigned in full, regardless of what was assigned earlier", async () => {
    const id = await stageBatch(Array.from({ length: 30 }, (_, i) => student("Second Day", i)), { amode: "AUTO" });
    await validateAndRun(id);
    expect((await adm("select assigned_count, created_count from public.import_batches where id=$1", [id]))[0]).toEqual({ assigned_count: 30, created_count: 30 });
  });
  it("earlier manual assignments are not subtracted from a new distribution (targets 5 vs 3 already assigned)", async () => {
    const pia = await createUser(db, "Priya", "COUNSELLOR", { capacity: 5 });
    const manual = await adm("select id from public.leads where assigned_to is null and stage not in ('NOT_INTERESTED','CLOSED','INVALID_LEAD','NOT_ELIGIBLE') order by created_at limit 3");
    await q(admin, "select public.crm_assign_leads($1::uuid[], $2)", [manual.map((m: any) => m.id), pia]);
    const id = await stageBatch(Array.from({ length: 10 }, (_, i) => student("Remaining", i)), { amode: "AUTO" });
    await adm("update public.user_profiles set is_available=false where id=$1", [adithya]);       // only Priya is available now
    await validateAndRun(id);
    await adm("update public.user_profiles set is_available=true where id=$1", [adithya]);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [id, pia]))[0].n).toBe(10);
  });
  it("Keep Unassigned (NONE) never assigns, even with available counsellors and a configured auto-assignment setting", async () => {
    await adm("update public.app_settings set value = jsonb_set(value, '{enabled}', 'true') where key='auto_assignment'");
    const before = (await adm("select count(*)::int n from public.lead_assignments"))[0].n;
    const id = await stageBatch(Array.from({ length: 40 }, (_, i) => student("Keep Unassigned", i)), { amode: "NONE" });
    await validateAndRun(id);
    await adm("update public.app_settings set value = jsonb_set(value, '{enabled}', 'false') where key='auto_assignment'");
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null", [id]))[0].n).toBe(0);
    expect((await adm("select count(*)::int n from public.lead_assignments"))[0].n).toBe(before);
  });
  it("SINGLE and COLUMN assignment are not limited by the counsellor's target (10); the legacy override flag changes nothing", async () => {
    const cap = await createUser(db, "Capped", "COUNSELLOR", { capacity: 10 });
    const s = await stageBatch(Array.from({ length: 25 }, (_, i) => student("Single Cap", i)), { amode: "SINGLE", assignTo: cap });
    await validateAndRun(s);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [s, cap]))[0].n).toBe(25);
    const col = await stageBatch(Array.from({ length: 6 }, (_, i) => student("Column Cap", i, { 5: "Capped" })), { amode: "COLUMN" });
    await validateAndRun(col);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [col, cap]))[0].n).toBe(6);
    const o = await stageBatch(Array.from({ length: 12 }, (_, i) => student("Override", i)), { amode: "SINGLE", assignTo: cap, override: true });
    await validateAndRun(o);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [o, cap]))[0].n).toBe(12);
  });
  it("an unavailable or inactive counsellor is never assigned anything", async () => {
    const off = await createUser(db, "Off Duty", "COUNSELLOR", { capacity: 50 });
    await adm("update public.user_profiles set is_available=false where id=$1", [off]);
    const id = await stageBatch(Array.from({ length: 5 }, (_, i) => student("Off Duty Lead", i)), { amode: "SINGLE", assignTo: off });
    await validateAndRun(id);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to is not null", [id]))[0].n).toBe(0);
  });
});

describe("TASK 1 — dashboard accuracy: current state vs cumulative funnel", () => {
  it("assigned + unassigned-open + unassigned-closed always add up to the total; labels map to distinct measures", async () => {
    const s = await stats("ALL");
    expect(s.current_assigned + s.current_unassigned_open + s.current_unassigned_closed).toBe(s.total_unique);
    expect(s.current_open + s.current_closed).toBe(s.total_unique);
    expect(s.current_unassigned_closed).toBeGreaterThan(0);                               // closed imports without an owner are NOT "unassigned work"
    expect(s.assignment_events).toBeGreaterThan(0);
    expect(s.contacted).toBeGreaterThanOrEqual(s.interested);                             // cumulative funnel is monotonic
    expect(s.interested).toBeGreaterThanOrEqual(s.qualified);
    expect(s.current_new_stage + s.contacted).toBeLessThanOrEqual(s.total_unique);        // "in New Lead now" and "ever contacted" are different questions
  });
  it("a lead that moves back from Interested keeps counting in the cumulative funnel but not in the current stage", async () => {
    const lead = (await adm("select id, version from public.leads where assigned_to=$1 and stage='NEW_LEAD' limit 1", [adithya]))[0];
    const before = await stats("ALL");
    let r = await updateLead(admin, lead.id, lead.version, { p_stage: "INTERESTED" });
    r = await updateLead(admin, lead.id, (await adm("select version from public.leads where id=$1", [lead.id]))[0].version, { p_stage: "CONTACTED" });
    const after = await stats("ALL");
    expect(after.interested).toBe(before.interested + 1);                                  // cumulative: ever interested
    expect(after.current_interested).toBe(before.current_interested);                      // current stage: not interested any more
    expect(after.contacted).toBe(before.contacted + 1);
    void r;
  });
  it("assignment events follow the selected period, current ownership does not", async () => {
    const future = (await one(admin, "select public.crm_dashboard_stats('2090-01-01','2091-01-01','ALL') s")).s;
    expect(future).toMatchObject({ total_unique: 0, assignment_events: 0, current_assigned: 0 });
  });
});

describe("TASK 3 — testing mode and production/test isolation", () => {
  let testBatch: string, genuine: string;
  it("a TEST import marks its leads, never touches genuine students, and is excluded from production KPIs by default", async () => {
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: "Genuine Gita", mobile: "+919555000001", admission_year: 2027 })]);
    genuine = (await adm("select id from public.leads where mobile='+919555000001'"))[0].id;
    const prodBefore = await stats(); const allBefore = await stats("ALL");
    testBatch = await stageBatch([
      ["TEST Student 1", "9555000011", "t1@example.com", "BBA", "", "", "", "TEST DATA — DO NOT CONTACT", ""],
      ["TEST Student 2", "9555000012", "t2@example.com", "BBA", "Qualified", "", "", "TEST DATA — DO NOT CONTACT", ""],
      ["Genuine Gita", "9555000001", "", "BBA", "", "", "", "TEST DATA — DO NOT CONTACT", ""],        // collides with a genuine student → skipped, never merged
      ["Someone Else", "9555000001", "", "BBA", "", "", "", "TEST DATA — DO NOT CONTACT", ""],        // shares a genuine phone → skipped, never flagged
    ], { test: true, amode: "SINGLE", assignTo: adithya, override: true });
    await validateAndRun(testBatch);
    expect((await adm("select is_synthetic from public.leads where import_batch_id=$1", [testBatch])).map((r: any) => r.is_synthetic)).toEqual([true, true]);
    expect((await adm("select total_enquiries, needs_review, import_batch_id from public.leads where id=$1", [genuine]))[0]).toEqual({ total_enquiries: 1, needs_review: false, import_batch_id: null });
    expect((await adm("select skipped_count, created_count from public.import_batches where id=$1", [testBatch]))[0]).toEqual({ skipped_count: 2, created_count: 2 });
    const prodAfter = await stats(); const allAfter = await stats("ALL"); const testOnly = await stats("TEST");
    expect(prodAfter.total_unique).toBe(prodBefore.total_unique);                            // production KPIs unchanged by the test import
    expect(prodAfter.total_enquiries).toBe(prodBefore.total_enquiries);
    expect(allAfter.total_unique).toBe(allBefore.total_unique + 2);
    expect(testOnly).toMatchObject({ total_unique: 2, total_enquiries: 2, qualified: 1, scope: "TEST" });
    expect((await one(admin, "select public.crm_dashboard_stats($1,$2) s", ALL)).s.total_unique).toBe(prodAfter.total_unique);   // legacy 2-argument call = production
  });
  it("charts, source and campaign reports and team performance honour the scope", async () => {
    const src = async (sc: string) => ((await one(admin, "select public.crm_source_analytics($1,$2,$3) s", [...ALL, sc])).s as any[]).reduce((n, r) => n + r.unique_leads, 0);
    expect(await src("TEST")).toBe(2); expect(await src("PRODUCTION") + 2).toBe(await src("ALL"));
    const ch = async (sc: string) => (await one(admin, "select public.crm_chart_data($1,$2,$3) s", [...ALL, sc])).s.funnel[0].count;
    expect(await ch("TEST")).toBe(2);
    const camp = (await one(admin, "select public.crm_campaign_performance($1,$2,'TEST') s", ALL)).s as any[];
    expect(camp.reduce((n, r) => n + r.leads, 0)).toBe(2);
    const team = async (sc: string) => ((await one(admin, "select public.crm_team_performance($1,$2,$3) s", [...ALL, sc])).s as any[]).find((t) => t.id === adithya).leads_assigned;
    expect(await team("TEST")).toBe(2); expect(await team("ALL")).toBe(await team("PRODUCTION") + 2);
  });
  it("test leads cannot receive outbound WhatsApp (database-enforced); production leads and inbound still work", async () => {
    const t = (await adm("select id from public.leads where import_batch_id=$1 limit 1", [testBatch]))[0].id;
    const conv = (await adm("insert into public.whatsapp_conversations (lead_id, wa_id) values ($1,'919555000011') returning id", [t]))[0].id;
    await expect(db.admin.query("insert into public.whatsapp_messages (conversation_id, lead_id, direction, body, status) values ($1,$2,'OUTBOUND','hi','QUEUED')", [conv, t])).rejects.toMatchObject({ message: expect.stringMatching(/test lead/) });
    await adm("insert into public.whatsapp_messages (conversation_id, lead_id, direction, body, status) values ($1,$2,'INBOUND','hello','RECEIVED')", [conv, t]);
    const gconv = (await adm("insert into public.whatsapp_conversations (lead_id, wa_id) values ($1,'919555000001') returning id", [genuine]))[0].id;
    await adm("insert into public.whatsapp_messages (conversation_id, lead_id, direction, body, status) values ($1,$2,'OUTBOUND','hi','SENT')", [gconv, genuine]);
    await adm("delete from public.whatsapp_messages where conversation_id = $1", [conv]); await adm("delete from public.whatsapp_conversations where id=$1", [conv]);
  });
  it("internal follow-ups and simulated call outcomes work on test leads, and the counsellor's own dashboard follows the scope", async () => {
    const t = (await adm("select id, version from public.leads where import_batch_id=$1 and stage='NEW_LEAD' limit 1", [testBatch]))[0];
    const when = new Date(Date.now() + 26 * 3600_000).toISOString();
    await updateLead(adithya, t.id, t.version, { p_stage: "CONTACTED", p_call_outcome: "CONNECTED", p_follow_up_at: when });
    expect((await adm("select count(*)::int n from public.call_logs where lead_id=$1", [t.id]))[0].n).toBe(1);
    expect((await adm("select count(*)::int n from public.follow_ups where lead_id=$1 and status='PENDING'", [t.id]))[0].n).toBe(1);
    expect((await stats("TEST", adithya)).total_unique).toBe(2);
    expect((await stats(undefined, adithya)).total_unique).toBe((await adm("select count(*)::int n from public.leads where assigned_to=$1 and not is_synthetic and deleted_at is null", [adithya]))[0].n);   // daily targets never cap what a counsellor owns
  });
  it("only administrators can flag or unflag a batch, and flagging is reversible and audited", async () => {
    await expect(q(adithya, "select public.crm_set_batch_test_flag($1,true)", [testBatch])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
    const prod = await stageBatch([student("Flag Me", 1), student("Flag Me", 2)]); await validateAndRun(prod);
    const p0 = (await stats()).total_unique;
    expect((await one(admin, "select public.crm_set_batch_test_flag($1,true) n", [prod])).n).toBe(2);
    expect((await stats()).total_unique).toBe(p0 - 2);
    expect((await one(admin, "select public.crm_set_batch_test_flag($1,false) n", [prod])).n).toBe(2);
    expect((await stats()).total_unique).toBe(p0);
    expect((await adm("select count(*)::int n from public.audit_logs where action in ('BATCH_MARKED_TEST','BATCH_UNMARKED_TEST')"))[0].n).toBeGreaterThanOrEqual(2);
  });
});

describe("TASK 2 — test data cleanup safety", () => {
  let batch: string, genuineId: string; const leadOf = async (name: string) => (await adm("select * from public.leads where full_name=$1 and import_batch_id=$2", [name, batch]))[0];
  const M = "TEST DATA — DO NOT CONTACT";
  it("preview lists exactly the matching fictional leads and every dependent record; names alone are not enough; unsafe leads are flagged", async () => {
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: "Real Parent Phone", mobile: "+919666000099", admission_year: 2027 })]);
    genuineId = (await adm("select id from public.leads where mobile='+919666000099'"))[0].id;
    batch = await stageBatch([
      ["TEST Student A", "9666000001", "a@example.com", "MBA", "", "", "", M, ""], ["TEST Student B", "9666000002", "b@example.com", "MBA", "Contacted", "", "", M, ""],
      ["TEST Student C", "9666000003", "", "MBA", "", "", "", M, ""], ["TEST Student D", "9666000004", "d@example.org", "MBA", "", "", "", M, ""],
      ["TEST Shared Phone", "9666000099", "", "MBA", "", "", "", M, ""],                    // shares a genuine student's phone → duplicate-review record
      ["TEST No Marker", "9666000005", "n@example.com", "MBA", "", "", "", "", ""],         // name only → untouched
      ["Plain Name", "9666000006", "p@example.com", "MBA", "", "", "", M, ""],              // marker only → untouched
      ["TEST Real Email", "9666000007", "me@gmail.com", "MBA", "", "", "", M, ""],          // genuine-looking e-mail → untouched
      ["TEST Admitted", "9666000008", "", "MBA", "", "", "", M, ""],                        // verified admission → excluded
      ["TEST Genuine Enquiry", "9666000009", "", "MBA", "", "", "", M, ""],                 // later made a real enquiry → excluded
    ], { amode: "SINGLE", assignTo: await createUser(db, "Cleanup Owner", "COUNSELLOR", { capacity: 100 }) });
    await validateAndRun(batch);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1", [batch]))[0].n).toBe(10);
    const a = await leadOf("TEST Student A"), b = await leadOf("TEST Student B");
    const when = new Date(Date.now() + 5 * 3600_000).toISOString();
    await updateLead(admin, a.id, a.version, { p_stage: "CONTACTED", p_call_outcome: "CONNECTED", p_follow_up_at: when });
    await adm("insert into public.applications (lead_id) values ($1)", [b.id]);
    await adm("insert into public.consent_records (lead_id, channel, given) values ($1,'IMPORT',true)", [b.id]);
    const adm8 = await leadOf("TEST Admitted");
    await adm("insert into public.admissions (lead_id, status, verified_at) values ($1,'VERIFIED',now())", [adm8.id]); await adm("update public.leads set admission_confirmed_at=now() where id=$1", [adm8.id]);
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "META", full_name: "TEST Genuine Enquiry", mobile: "+919666000009", admission_year: 2027 })]);

    const p = (await one(admin, "select public.crm_test_cleanup_preview($1) r", [batch])).r;
    expect(p).toMatchObject({ leads_in_batch: 10, eligible_leads: 5, not_test_like: 3 });
    expect(p.batch).toMatchObject({ id: batch, test_cleaned_at: null });
    expect(p.needs_manual_review.map((m: any) => m.reasons[0]).sort()).toEqual(["has an enquiry that did not come from this import", "verified or confirmed admission"]);
    expect(p.will_delete).toMatchObject({ leads: 5, enquiries: 5, assignments: 5, applications: 1, consent_records: 6 });
    expect(p.will_delete.call_logs).toBeGreaterThanOrEqual(1); expect(p.will_delete.follow_ups).toBeGreaterThanOrEqual(1); expect(p.will_delete.status_history).toBeGreaterThanOrEqual(2);
    expect(p.will_delete.duplicate_review).toBeGreaterThanOrEqual(1); expect(p.will_delete.notifications).toBeGreaterThanOrEqual(0);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1", [batch]))[0].n).toBe(10);       // preview deleted nothing
  });
  it("is administrator-only: counsellors and anonymous callers are refused for preview, execute, flag and audit", async () => {
    for (const sql of ["select public.crm_test_cleanup_preview($1)", "select public.crm_test_cleanup_execute($1,'DELETE TEST DATA',5)", "select public.crm_set_batch_test_flag($1,true)"]) {
      await expect(q(adithya, sql, [batch])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
      await expect(db.anon((c) => c.query(sql, [batch]))).rejects.toMatchObject({ code: "42501" });
      await expect(db.service((c) => c.query(sql, [batch]))).rejects.toMatchObject({ code: "42501" });
    }
    await expect(q(adithya, "select public.crm_assignment_audit()")).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
  });
  it("requires the exact phrase and the previewed count; nothing is deleted otherwise", async () => {
    for (const phrase of ["", "delete test data", "DELETE TEST DATA ", "DELETE", "DELETE TEST  DATA"]) {
      await expect(q(admin, "select public.crm_test_cleanup_execute($1,$2,5)", [batch, phrase])).rejects.toMatchObject({ message: expect.stringMatching(/DELETE TEST DATA/) });
    }
    await expect(q(admin, "select public.crm_test_cleanup_execute($1,'DELETE TEST DATA',9)", [batch])).rejects.toMatchObject({ message: expect.stringMatching(/changed since the preview/) });
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1", [batch]))[0].n).toBe(10);
  });
  it("is transactional: a failure part-way rolls back everything", async () => {
    await adm(`create function public._boom() returns trigger language plpgsql as $$ begin if old.full_name = 'TEST Student D' then raise exception 'boom'; end if; return old; end $$`);
    await adm("create trigger trg_boom before delete on public.leads for each row execute function public._boom()");
    await expect(q(admin, "select public.crm_test_cleanup_execute($1,'DELETE TEST DATA',5)", [batch])).rejects.toMatchObject({ message: expect.stringMatching(/boom/) });
    await adm("drop trigger trg_boom on public.leads"); await adm("drop function public._boom()");
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1", [batch]))[0].n).toBe(10);
    expect((await adm("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.import_batch_id=$1", [batch]))[0].n).toBeGreaterThan(5);
    expect((await adm("select test_cleaned_at from public.import_batches where id=$1", [batch]))[0].test_cleaned_at).toBeNull();
  });
  it("deletes only the confirmed fictional leads and their dependents; everything else is preserved; the batch and an audit record remain", async () => {
    const count = async (t: string) => (await adm(`select count(*)::int n from public.${t}`))[0].n;
    const before = { users: await count("user_profiles"), auth: (await adm("select count(*)::int n from auth.users"))[0].n, settings: await count("app_settings"), integ: await count("integration_settings"), cron: await count("cron_job_runs"), audits: await count("audit_logs"), campaigns: await count("campaigns") };
    const ids = (await adm("select id from public.leads where import_batch_id=$1 and full_name in ('TEST Student A','TEST Student B','TEST Student C','TEST Student D','TEST Shared Phone')", [batch])).map((r: any) => r.id);
    expect((await adm("select needs_review from public.leads where id=$1", [genuineId]))[0].needs_review).toBe(true);
    const r = (await one(admin, "select public.crm_test_cleanup_execute($1,'DELETE TEST DATA',5) r", [batch])).r;
    expect(r.leads_deleted).toBe(5);
    expect((await adm("select full_name from public.leads where import_batch_id=$1 order by full_name", [batch])).map((x: any) => x.full_name)).toEqual(["Plain Name", "TEST Admitted", "TEST Genuine Enquiry", "TEST No Marker", "TEST Real Email"]);
    for (const t of ["lead_enquiries", "lead_assignments", "call_logs", "follow_ups", "lead_status_history", "lead_activities", "lead_notes", "applications", "notifications", "consent_records", "whatsapp_conversations"]) {
      expect((await adm(`select count(*)::int n from public.${t} where lead_id = any($1)`, [ids]))[0].n, t).toBe(0);
    }
    expect((await adm("select count(*)::int n from public.duplicate_candidates where lead_id = any($1) or matched_lead_id = any($1)", [ids]))[0].n).toBe(0);
    expect((await adm("select full_name, needs_review from public.leads where id=$1", [genuineId]))[0]).toEqual({ full_name: "Real Parent Phone", needs_review: false });     // genuine lead survives, review flag cleared
    expect((await adm("select count(*)::int n from public.admissions where status='VERIFIED'"))[0].n).toBe(1);                                                                    // the verified admission survived
    expect({ users: await count("user_profiles"), auth: (await adm("select count(*)::int n from auth.users"))[0].n, settings: await count("app_settings"), integ: await count("integration_settings"), cron: await count("cron_job_runs"), campaigns: await count("campaigns") })
      .toEqual({ users: before.users, auth: before.auth, settings: before.settings, integ: before.integ, cron: before.cron, campaigns: before.campaigns });
    expect(await count("audit_logs")).toBeGreaterThan(before.audits);
    const log = (await adm("select details, actor_id from public.audit_logs where action='TEST_DATA_CLEANED' and entity_id=$1", [batch]))[0];
    expect(log.actor_id).toBe(admin); expect(JSON.stringify(log.details)).not.toMatch(/9666|@example|TEST Student/);          // no personal data in the audit record
    const b = (await adm("select is_test, test_cleaned_at, test_cleaned_by, status, total_rows, test_cleanup_summary from public.import_batches where id=$1", [batch]))[0];
    expect(b).toMatchObject({ is_test: true, test_cleaned_by: admin, status: "COMPLETED", total_rows: 10 }); expect(b.test_cleaned_at).not.toBeNull(); expect(b.test_cleanup_summary.leads_deleted).toBe(5);
    expect((await adm("select count(*)::int n from public.import_rows where batch_id=$1", [batch]))[0].n).toBe(10);        // import history rows kept
  });
  it("running it again is harmless: nothing left to delete, excluded leads still need manual review", async () => {
    await expect(q(admin, "select public.crm_test_cleanup_execute($1,'DELETE TEST DATA',2)", [batch])).rejects.toMatchObject({ message: expect.stringMatching(/no matching test leads/) });
    const p = (await one(admin, "select public.crm_test_cleanup_preview($1) r", [batch])).r;
    expect(p).toMatchObject({ eligible_leads: 0, leads_in_batch: 5 }); expect(p.batch.test_cleaned_at).not.toBeNull(); expect(p.needs_manual_review).toHaveLength(2);
  });
  it("dashboard figures refresh to match after cleanup", async () => {
    const s = await stats("ALL");
    expect(s.current_assigned + s.current_unassigned_open + s.current_unassigned_closed).toBe(s.total_unique);
    expect((await one(admin, "select public.crm_assignment_audit() a")).a.totals.leads).toBe(s.total_unique);
  });
});

describe("TASK 4 — complete workflow with realistic roles", () => {
  it("manual create → bulk assign → reassign → counsellor call outcome + follow-up → complete → admin reports; counsellor isolation", async () => {
    const c2 = await createUser(db, "Counsellor Two", "COUNSELLOR", { capacity: 50 });
    const made = (await one(admin, "select public.crm_create_manual_lead($1::jsonb, $2) r", [JSON.stringify({ full_name: "Workflow Student", mobile: "9777000001", programme: "BCA", consent: true }), adithya])).r;
    const id = made.lead_id as string;
    expect((await adm("select assigned_to from public.leads where id=$1", [id]))[0].assigned_to).toBe(adithya);
    expect(await q(c2, "select id from public.leads where id=$1", [id])).toHaveLength(0);                                  // other counsellor cannot see it
    await q(admin, "select public.crm_assign_leads($1::uuid[], $2, 'Workload balancing')", [[id], c2]);                    // reassignment
    expect(await q(adithya, "select id from public.leads where id=$1", [id])).toHaveLength(0);
    expect(await q(c2, "select id from public.leads where id=$1", [id])).toHaveLength(1);
    expect((await adm("select count(*)::int n from public.lead_assignments where lead_id=$1", [id]))[0].n).toBe(2);        // assignment history kept
    const v = (await adm("select version from public.leads where id=$1", [id]))[0].version;
    await updateLead(c2, id, v, { p_stage: "INTERESTED", p_call_outcome: "CONNECTED", p_follow_up_at: new Date(Date.now() + 3 * 3600_000).toISOString() });
    const fu = (await adm("select id from public.follow_ups where lead_id=$1 and status='PENDING'", [id]))[0].id;
    await q(c2, "select public.crm_complete_follow_up($1,'Spoke to parent')", [fu]);
    expect((await adm("select status from public.follow_ups where id=$1", [fu]))[0].status).toBe("COMPLETED");
    await expect(q(adithya, "select public.crm_complete_follow_up($1,'x')", [fu])).rejects.toBeTruthy();
    const perf = ((await one(admin, "select public.crm_team_performance($1,$2,'PRODUCTION') s", ALL)).s as any[]).find((t) => t.id === c2);
    expect(perf).toMatchObject({ leads_assigned: 1, contact_attempts: 1, successful_connections: 1, followups_completed: 1, interested_students: 1 });
    await expect(q(c2, "select public.crm_team_performance($1,$2,'PRODUCTION')", ALL)).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
  });
  it("duplicate detection through manual creation: same mobile + name is matched, shared mobile + different name goes to review", async () => {
    const again = (await one(admin, "select public.crm_create_manual_lead($1::jsonb, null) r", [JSON.stringify({ full_name: "Workflow Student", mobile: "9777000001", programme: "BCA", consent: true })])).r;
    expect(again.is_new ?? false).toBe(false);
    const sib = (await one(admin, "select public.crm_create_manual_lead($1::jsonb, null) r", [JSON.stringify({ full_name: "Different Child", mobile: "9777000001", consent: true })])).r;
    expect((await adm("select needs_review from public.leads where id=$1", [sib.lead_id]))[0].needs_review).toBe(true);
  });
  it("realtime: the tables the dashboards subscribe to are published, and RLS still isolates counsellors", async () => {
    const pub = (await adm("select tablename from pg_publication_tables where pubname='supabase_realtime'")).map((r: any) => r.tablename);
    for (const t of ["leads", "lead_assignments", "follow_ups", "lead_status_history", "notifications", "import_batches"]) expect(pub, t).toContain(t);
    expect(await q(adithya, "select id from public.import_batches")).toHaveLength(0);
    expect((await q(admin, "select id from public.import_batches")).length).toBeGreaterThan(0);
  });
  it("the service role still works for server adapters and cannot read staged import rows", async () => {
    const lead = (await db.service(async (c) => (await c.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "WEBSITE", acquisition_source: "WEBSITE", external_id: "wf-1", full_name: "Web Lead", mobile: "9777000055", consent: true })])).rows[0].r)) as any;
    expect(lead.is_new).toBe(true);
    await expect(db.service((c) => c.query("select * from public.import_rows"))).rejects.toMatchObject({ code: "42501" });
  });
  it("migration 0012 is idempotent and preserves data", async () => {
    const sql = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../../supabase/migrations/0012_test_data_management.sql"), "utf8");
    const n = (await adm("select count(*)::int n from public.leads"))[0].n;
    await db.admin.query(sql); await db.admin.query(sql);
    expect((await adm("select count(*)::int n from public.leads"))[0].n).toBe(n);
    expect((await stats("ALL")).total_unique).toBe(n);
  });
});
