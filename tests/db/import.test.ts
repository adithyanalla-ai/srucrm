import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { normaliseRow } from "../../src/lib/import/schema";

/** Bulk import, exercised through the real roles (authenticated admin / counsellor / anon) exactly as the API routes use it. */
let db: TestDb, admin: string, c1: string, c2: string, c3: string;
const q = (u: string, sql: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, p)).rows);
const one = async (u: string, sql: string, p: unknown[] = []) => (await q(u, sql, p))[0];
const adm = (sql: string, p: unknown[] = []) => db.admin.query(sql, p).then((r) => r.rows);
const MAP = { "0": "full_name", "1": "mobile", "2": "email", "3": "programme", "4": "stage", "5": "assignee", "6": "consent", "7": "remarks", "8": "city" };

type Opt = { dup?: "MATCH" | "SKIP"; amode?: string; assignTo?: string | null; source?: string; campaign?: string; consent?: boolean };
async function stageBatch(cells: string[][], o: Opt = {}) {
  const id = (await one(admin, "select public.crm_import_create_batch($1) as id", [JSON.stringify({ file_name: "leads.xlsx", file_type: "xlsx", file_size: 1000, headers: ["Name", "Mobile"] })])).id as string;
  for (let i = 0; i < cells.length; i += 1000) await q(admin, "select public.crm_import_stage_raw($1,$2)", [id, JSON.stringify(cells.slice(i, i + 1000).map((r, j) => ({ row_no: i + j + 2, raw: r })))]);
  await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: o.source ?? "Educational Expo", campaign_name: o.campaign ?? "Hyderabad Education Expo 2027", admission_year: 2027, duplicate_mode: o.dup ?? "MATCH", assignment_mode: o.amode ?? "NONE", assign_to: o.assignTo ?? null, consent_confirmed: o.consent ?? true })]);
  return id;
}
async function validate(id: string) {
  const rows = (await one(admin, "select public.crm_import_rows_page($1,0,1000,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[];
  const out = rows.map((r) => { const n = normaliseRow(r.raw, MAP); return { row_no: r.row_no, data: n.data, errors: n.errors, warnings: n.warnings }; });
  await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(out)]);
  return (await one(admin, "select public.crm_import_finalize_validation($1) as s", [id])).s as Record<string, number>;
}
async function runAll(id: string, limit = 100) {
  let r: Record<string, number | string> = {};
  for (let i = 0; i < 200; i++) { r = (await one(admin, "select public.crm_import_process_chunk($1,$2) as r", [id, limit])).r; if (r.remaining === 0) break; }
  return r;
}
const batch = (id: string) => one(admin, "select * from public.import_batches where id=$1", [id]);
const leadsOf = (id: string) => adm("select * from public.leads where import_batch_id=$1 order by lead_code", [id]);

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN");
  c1 = await createUser(db, "Counsellor One", "COUNSELLOR", { capacity: 2 });
  c2 = await createUser(db, "Counsellor Two", "COUNSELLOR", { capacity: 50 });
  c3 = await createUser(db, "Counsellor Three", "COUNSELLOR");
  await adm("update public.user_profiles set is_available=false where id=$1", [c3]);
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("permissions (real roles)", () => {
  it("counsellor and anon cannot call any import function or read staged data", async () => {
    const id = await stageBatch([["Asha", "9000000011"]]);
    for (const who of [c1]) {
      for (const sql of ["select public.crm_import_create_batch('{}')", "select public.crm_import_stage_raw(gen_random_uuid(),'[]')", "select public.crm_import_configure(gen_random_uuid(),'{}')",
        "select public.crm_import_rows_page(gen_random_uuid())", "select public.crm_import_apply_validation(gen_random_uuid(),'[]')", "select public.crm_import_finalize_validation(gen_random_uuid())",
        "select public.crm_import_process_chunk(gen_random_uuid())", "select public.crm_import_retry_failed(gen_random_uuid())"]) {
        await expect(q(who, sql)).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission|permission denied/i) });
      }
      expect(await q(who, "select id from public.import_batches")).toHaveLength(0);       // RLS: admin-only
      await expect(q(who, "select * from public.import_rows")).rejects.toMatchObject({ code: "42501" });
    }
    await expect(db.anon((c) => c.query("select public.crm_import_rows_page($1)", [id]))).rejects.toMatchObject({ code: "42501" });
    await expect(db.anon((c) => c.query("select * from public.import_batches"))).rejects.toMatchObject({ code: "42501" });
    await expect(q(admin, "select * from public.import_rows")).rejects.toMatchObject({ code: "42501" });          // not even admins read staged rows directly
    expect(await q(admin, "select id from public.import_batches where id=$1", [id])).toHaveLength(1);
  });
  it("purge and internal helpers are not callable by any client role", async () => {
    for (const fn of ["public.crm_import_purge()", "public._import_recount(gen_random_uuid())", "public._import_pick_counsellor()"]) {
      await expect(q(admin, `select ${fn}`)).rejects.toMatchObject({ code: "42501" });
      await expect(db.service((c) => c.query(`select ${fn}`))).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("the service role needs no new table privileges", async () => {
    await expect(db.service((c) => c.query("select * from public.import_rows"))).rejects.toMatchObject({ code: "42501" });
  });
});

describe("end-to-end import", () => {
  it("creates leads with provenance, handles duplicates, review, stages, Telugu/Hindi and never messages anyone", async () => {
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "META", full_name: "Existing Student", mobile: "+919000000022", programme: "MBA", admission_year: 2027 })]);
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: "Parent Phone Owner", mobile: "+919000000033", admission_year: 2027 })]);
    const id = await stageBatch([
      ["శ్రీనివాస్ రెడ్డి", "9000000011", "sri@example.com", "B.Tech", "", "", "Given", "Met at expo", "Hyderabad"],        // 2: new, Telugu
      ["राहुल शर्मा", "+91 90000-00012", "", "BBA", "Qualified", "", "Not given", "", ""],                              // 3: new, Hindi, stage Qualified
      ["Existing Student", "9000000022", "", "MBA", "", "", "", "", ""],                                              // 4: existing → repeat enquiry
      ["Sibling Child", "9000000033", "", "BCA", "", "", "", "", ""],                                                 // 5: shared mobile, different name → review
      ["శ్రీనివాస్ రెడ్డి", "9000000011", "", "B.Tech", "", "", "", "", ""],                                          // 6: in-file duplicate of row 2
      ["Bad Mobile", "12345", "", "", "", "", "", "", ""],                                                           // 7: invalid
      ["Closed Lead", "9000000014", "", "", "Not Interested", "", "", "", ""],                                       // 8: terminal stage
      ["Admitted Claim", "9000000015", "", "", "Admission Confirmed", "", "", "", ""],                               // 9: unsupported stage → invalid
    ]);
    const s = await validate(id);
    expect(s).toMatchObject({ total_rows: 8, invalid_rows: 2, existing_rows: 1, review_rows: 1, in_file_dup_rows: 1 });
    const bad = (await one(admin, "select public.crm_import_rows_page($1,0,50,'INVALID',false) as r", [id])).r as { row_no: number; errors: string[] }[];
    expect(bad.map((r) => r.row_no)).toEqual([7, 9]);
    expect(bad[1].errors[0]).toMatch(/cannot be set by import/);

    const before = await adm("select count(*)::int n from public.whatsapp_messages");
    const r = await runAll(id);
    expect(r).toMatchObject({ remaining: 0, status: "COMPLETED", created: 4, repeat_enquiries: 2, failed: 0 });   // new: rows 2, 3, 5 (review) and 8; repeats: rows 4 and 6
    const b = await batch(id);
    expect(b.created_count + b.repeat_count).toBe(6);
    expect(b.status).toBe("COMPLETED"); expect(b.purge_after).not.toBeNull();

    const leads = await leadsOf(id);
    const tel = leads.find((l: any) => l.full_name === "శ్రీనివాస్ రెడ్డి");
    expect(tel).toMatchObject({ mobile: "+919000000011", acquisition_source: "IMPORT", source_detail: "Educational Expo", campaign_name: "Hyderabad Education Expo 2027", stage: "NEW_LEAD", consent_given: true });
    expect(tel.profile).toEqual({ city: "Hyderabad" });
    expect(tel.total_enquiries).toBe(2);                               // in-file duplicate became a repeat enquiry on the same lead
    const hindi = leads.find((l: any) => l.full_name === "राहुल शर्मा");
    expect(hindi).toMatchObject({ stage: "QUALIFIED", consent_given: false });
    expect(hindi.first_contacted_at && hindi.first_interested_at && hindi.first_qualified_at).toBeTruthy();
    expect((await adm("select new_stage, note from public.lead_status_history where lead_id=$1", [hindi.id]))[0]).toMatchObject({ new_stage: "QUALIFIED" });
    const closed = leads.find((l: any) => l.full_name === "Closed Lead");
    expect(closed).toMatchObject({ stage: "NOT_INTERESTED" }); expect(closed.closed_at).not.toBeNull(); expect(closed.closure_reason).toMatch(/Imported/);
    // existing student: matched, original acquisition source kept, enquiry added with batch provenance
    const ex = (await adm("select * from public.leads where full_name='Existing Student'"))[0];
    expect(ex).toMatchObject({ acquisition_source: "META", total_enquiries: 2, import_batch_id: null });
    expect(await adm("select channel, was_duplicate, source_detail from public.lead_enquiries where lead_id=$1 and import_batch_id=$2", [ex.id, id])).toEqual([{ channel: "IMPORT", was_duplicate: true, source_detail: "Educational Expo" }]);
    // shared contact with a different name is NEVER merged: new lead + duplicate-review candidate
    const sib = leads.find((l: any) => l.full_name === "Sibling Child");
    expect(sib.needs_review).toBe(true);
    expect(await adm("select 1 from public.duplicate_candidates where lead_id=$1", [sib.id])).toHaveLength(1);
    expect(b.review_count).toBe(1);
    // nothing was sent
    expect(await adm("select count(*)::int n from public.whatsapp_messages")).toEqual(before);
    // raw student data is cleared once rows succeed
    expect(await adm("select 1 from public.import_rows where batch_id=$1 and status='DONE' and (raw <> '[]'::jsonb or data <> '{}'::jsonb)", [id])).toHaveLength(0);
    // in-app notification flood is avoided: one summary, not one per lead
    expect((await adm("select count(*)::int n from public.notifications where kind in ('NEW_LEAD','REENQUIRY') and lead_id = any($1)", [leads.map((l: any) => l.id)]))[0].n).toBe(0);
    expect((await adm("select count(*)::int n from public.audit_logs where action='LEADS_IMPORTED' and entity_id=$1", [id]))[0].n).toBe(1);
  });

  it("is idempotent: repeated chunk calls and replayed rows never create duplicates", async () => {
    const id = await stageBatch([["Idem One", "9000000041", "", "", "", "", "", "", ""], ["Idem Two", "9000000042", "", "", "", "", "", "", ""]]);
    await validate(id);
    await runAll(id);
    await runAll(id); await runAll(id);                            // late duplicate calls (network retries)
    const counts = async () => ({ leads: (await adm("select count(*)::int n from public.leads where mobile in ('+919000000041','+919000000042')"))[0].n, enq: (await adm("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.mobile in ('+919000000041','+919000000042')"))[0].n });
    expect(await counts()).toEqual({ leads: 2, enq: 2 });
    // simulate a crash between "enquiry committed" and "row marked done": restore a row to VALID with its data and re-run
    await adm("update public.import_batches set status='PROCESSING' where id=$1", [id]);
    await adm("update public.import_rows set status='VALID', result=null, data=$2 where batch_id=$1 and row_no=2", [id, JSON.stringify({ full_name: "Idem One", mobile: "+919000000041" })]);
    await runAll(id);
    expect(await counts()).toEqual({ leads: 2, enq: 2 });
    expect((await adm("select status, result from public.import_rows where batch_id=$1 and row_no=2", [id]))[0]).toEqual({ status: "DONE", result: "NEW" });
  });

  it("is resumable across small interrupted chunks", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => [`Chunk Student ${i}`, `90000${String(50000 + i)}`, "", "", "", "", "", "", ""]);
    const id = await stageBatch(rows);
    await validate(id);
    const first = (await one(admin, "select public.crm_import_process_chunk($1,10) as r", [id])).r;
    expect(first).toMatchObject({ processed: 10, remaining: 15, status: "PROCESSING" });
    expect((await batch(id)).status).toBe("PROCESSING");
    const done = await runAll(id, 10);                              // "resume"
    expect(done).toMatchObject({ remaining: 0, status: "COMPLETED", created: 25 });
    expect(await leadsOf(id)).toHaveLength(25);
  });

  it("rejects processing without confirmation, and reconfiguring after start", async () => {
    const id = await stageBatch([["No Consent", "9000000061", "", "", "", "", "", "", ""]], { consent: false });
    await validate(id);
    await expect(q(admin, "select public.crm_import_process_chunk($1)", [id])).rejects.toMatchObject({ message: expect.stringMatching(/permitted to hold/) });
    await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: "Referral", duplicate_mode: "MATCH", assignment_mode: "NONE", consent_confirmed: true })]);
    await validate(id); await runAll(id);
    await expect(q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: "Referral", consent_confirmed: true })])).rejects.toMatchObject({ message: expect.stringMatching(/already started/) });
    await expect(q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: "Not a category" })])).rejects.toBeTruthy();
  });
});

describe("duplicate modes", () => {
  it("SKIP leaves existing students untouched and reports them", async () => {
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: "Skip Me", mobile: "+919000000071", admission_year: 2027 })]);
    const id = await stageBatch([["Skip Me", "9000000071", "", "", "", "", "", "", ""], ["Fresh Face", "9000000072", "", "", "", "", "", "", ""], ["Fresh Face", "9000000072", "", "", "", "", "", "", ""]], { dup: "SKIP" });
    await validate(id); await runAll(id);
    const b = await batch(id);
    expect(b).toMatchObject({ created_count: 1, repeat_count: 0, skipped_count: 2 });
    expect((await adm("select total_enquiries from public.leads where mobile='+919000000071'"))[0].total_enquiries).toBe(1);
    expect((await adm("select result from public.import_rows where batch_id=$1 order by row_no", [id])).map((r: any) => r.result)).toEqual(["SKIPPED_EXISTING", "NEW", "SKIPPED_IN_FILE"]);
  });
});

describe("counsellor assignment", () => {
  it("AUTO distributes equally and ignores daily targets (2 and 3); unavailable counsellors get nothing", async () => {
    await adm("update public.user_profiles set daily_capacity = 50 where id=$1", [c2]);
    await adm("update public.user_profiles set daily_capacity = 2 where id=$1", [c1]);
    await adm("update public.user_profiles set daily_capacity = 3 where id=$1", [c2]);
    await adm("delete from public.lead_assignments");
    const rows = Array.from({ length: 8 }, (_, i) => [`Auto Student ${i}`, `9000001${String(100 + i)}`, "", "", "", "", "", "", ""]);
    const id = await stageBatch(rows, { amode: "AUTO" });
    await validate(id); await runAll(id);
    const per = await adm("select assigned_to, count(*)::int n from public.leads where import_batch_id=$1 group by 1", [id]);
    const by = Object.fromEntries(per.map((r: any) => [r.assigned_to ?? "none", r.n]));
    expect(by[c1]).toBe(4); expect(by[c2]).toBe(4); expect(by[c3]).toBeUndefined(); expect(by.none).toBeUndefined();   // targets 2 and 3 are only informational
    expect((await batch(id)).assigned_count).toBe(8);
    // each counsellor sees only their own imported leads (RLS), never the other's or the unassigned ones
    expect(await q(c1, "select id from public.leads where import_batch_id=$1", [id])).toHaveLength(4);
    expect(await q(c2, "select id from public.leads where import_batch_id=$1", [id])).toHaveLength(4);
    expect(await q(c3, "select id from public.leads where import_batch_id=$1", [id])).toHaveLength(0);
    expect((await adm("select count(*)::int n from public.lead_assignments where method='IMPORT'"))[0].n).toBe(8);
    // one summary notification per counsellor, not one per lead
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='LEAD_ASSIGNED'", [c1]))[0].n).toBe(1);
  });
  it("SINGLE assigns every new lead; COLUMN resolves names/e-mails and leaves unknown or ambiguous ones unassigned", async () => {
    await adm("update public.user_profiles set daily_capacity = 50");
    const s = await stageBatch([["Single A", "9000002001", "", "", "", "", "", "", ""], ["Single B", "9000002002", "", "", "", "", "", "", ""]], { amode: "SINGLE", assignTo: c2 });
    await validate(s); await runAll(s);
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1 and assigned_to=$2", [s, c2]))[0].n).toBe(2);
    const col = await stageBatch([["Col A", "9000002011", "", "", "", "Counsellor One", "", "", ""], ["Col B", "9000002012", "", "", "", "counsellor.two@sru.test", "", "", ""], ["Col C", "9000002013", "", "", "", "Nobody Here", "", "", ""]], { amode: "COLUMN" });
    await validate(col); await runAll(col);
    const m = Object.fromEntries((await adm("select full_name, assigned_to from public.leads where import_batch_id=$1", [col])).map((r: any) => [r.full_name, r.assigned_to]));
    expect(m).toEqual({ "Col A": c1, "Col B": c2, "Col C": null });
    expect((await adm("select warnings from public.import_rows where batch_id=$1 and row_no=4", [col]))[0].warnings[0]).toMatch(/unassigned/);
  });
  it("never reassigns an existing lead or touches its history", async () => {
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: "Owned Lead", mobile: "+919000003001", admission_year: 2027 })]);
    const lead = (await adm("select id from public.leads where mobile='+919000003001'"))[0].id;
    await adm("select public._assign_one($1,$2,$3,'MANUAL','test')", [lead, c1, admin]);
    await adm("update public.leads set stage='INTERESTED' where id=$1", [lead]);
    const id = await stageBatch([["Owned Lead", "9000003001", "", "", "Not Interested", "", "", "", ""]], { amode: "SINGLE", assignTo: c2 });
    await validate(id); await runAll(id);
    expect((await adm("select assigned_to, stage, closed_at from public.leads where id=$1", [lead]))[0]).toEqual({ assigned_to: c1, stage: "INTERESTED", closed_at: null });
    expect((await batch(id))).toMatchObject({ created_count: 0, repeat_count: 1 });
  });
});

describe("failures and retries", () => {
  it("a bad row fails alone, is reported, and only failed rows are retried", async () => {
    const id = await stageBatch([["Good Row", "9000004001", "", "", "", "", "", "", ""], ["Will Fail", "9000004002", "", "", "", "", "", "", ""], ["Good Row 2", "9000004003", "", "", "", "", "", "", ""]]);
    await validate(id);
    await adm("update public.import_rows set data = data || '{\"priority\":\"BOGUS\"}'::jsonb where batch_id=$1 and row_no=3", [id]);   // makes the core reject the row
    const r = await runAll(id);
    expect(r).toMatchObject({ created: 2, failed: 1, status: "COMPLETED_WITH_ERRORS" });
    expect((await adm("select error from public.import_rows where batch_id=$1 and status='FAILED'", [id]))[0].error).toBeTruthy();
    await adm("update public.import_rows set data = data - 'priority' where batch_id=$1 and row_no=3", [id]);                      // "correct" it
    expect(await one(admin, "select public.crm_import_retry_failed($1) as n", [id])).toEqual({ n: 1 });
    const after = await runAll(id);
    expect(after).toMatchObject({ created: 3, failed: 0, status: "COMPLETED" });
    expect((await adm("select count(*)::int n from public.leads where import_batch_id=$1", [id]))[0].n).toBe(3);
    await expect(q(admin, "select public.crm_import_retry_failed($1)", [id])).rejects.toMatchObject({ message: expect.stringMatching(/nothing to retry/) });
  });
  it("the database refuses statuses an import must never set, even if the app layer is bypassed", async () => {
    const id = await stageBatch([["Sneaky", "9000004011", "", "", "", "", "", "", ""]]);
    await validate(id);
    await adm("update public.import_rows set data = data || '{\"stage\":\"ADMISSION_CONFIRMED\"}'::jsonb where batch_id=$1", [id]);
    expect(await runAll(id)).toMatchObject({ created: 0, failed: 1 });
    expect((await adm("select count(*)::int n from public.leads where mobile='+919000004011'"))[0].n).toBe(0);
    expect((await adm("select count(*)::int n from public.admissions"))[0].n).toBe(0);
  });
});

describe("migration 0011", () => {
  it("is idempotent: re-applying changes nothing and keeps data and grants", async () => {
    const sql = require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../../supabase/migrations/0011_bulk_lead_import.sql"), "utf8");
    const before = (await adm("select count(*)::int n from public.import_batches"))[0].n;
    await db.admin.query(sql); await db.admin.query(sql);
    expect((await adm("select count(*)::int n from public.import_batches"))[0].n).toBe(before);
    expect(await q(admin, "select id from public.import_batches limit 1")).toHaveLength(1);
    await expect(q(c1, "select public.crm_import_rows_page(gen_random_uuid())")).rejects.toBeTruthy();
  });
});

describe("retention", () => {
  it("scrubs staged personal data after the retention window; keeps the counts", async () => {
    const id = await stageBatch([["Purge Me", "9000005001", "", "", "Admission Confirmed", "", "", "", ""], ["Purge Ok", "9000005002", "", "", "", "", "", "", ""]]);
    await validate(id); await runAll(id);
    expect((await adm("select count(*)::int n from public.import_rows where batch_id=$1 and raw <> '[]'::jsonb", [id]))[0].n).toBe(1);   // the invalid row is kept for correction
    expect((await adm("select public.crm_import_purge() as n"))[0].n).toBe(0);                                                             // not due yet
    await adm("update public.import_batches set purge_after = now() - interval '1 day' where id=$1", [id]);
    expect((await adm("select public.crm_import_purge() as n"))[0].n).toBe(1);
    expect((await adm("select count(*)::int n from public.import_rows where batch_id=$1 and raw <> '[]'::jsonb", [id]))[0].n).toBe(0);
    expect((await batch(id)).total_rows).toBe(2);
  });
});

describe("large imports", () => {
  it("imports 10,000 rows in bounded chunks", async () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => [`Bulk Student ${i}`, `9${String(100000000 + i).padStart(9, "0")}`, "", "B.Tech", "", "", i % 2 ? "Given" : "", "", ""]);
    const id = await stageBatch(rows, { amode: "AUTO" });
    const t0 = Date.now();
    for (;;) { const rr = (await one(admin, "select public.crm_import_rows_page($1,0,500,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[]; if (!rr.length) break;
      await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(rr.map((r) => ({ row_no: r.row_no, ...normaliseRow(r.raw, MAP) })))]); }
    await q(admin, "select public.crm_import_finalize_validation($1)", [id]);
    const tv = Date.now() - t0;
    const t1 = Date.now(); let worst = 0, chunks = 0;
    for (;;) { const c0 = Date.now(); const r = (await one(admin, "select public.crm_import_process_chunk($1,100) as r", [id])).r; worst = Math.max(worst, Date.now() - c0); chunks++; if (r.remaining === 0) break; }
    const b = await batch(id);
    console.log(`[import-perf] 10,000 rows: validate ${tv} ms, process ${Date.now() - t1} ms in ${chunks} chunks, slowest chunk ${worst} ms`);
    expect(b).toMatchObject({ total_rows: 10_000, created_count: 10_000, failed_count: 0, status: "COMPLETED" });
    expect(worst).toBeLessThan(6000);                              // each HTTP request stays far below Vercel's 60 s and Supabase's statement timeout
  }, 600_000);
});
