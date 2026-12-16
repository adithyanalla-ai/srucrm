import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";
import { normaliseRow } from "../../src/lib/import/schema";

/** Dashboard "Manage Imports": overview, previewed + phrase-confirmed cleanup of one or many import batches, protection rules, integrity. */
let db: TestDb, rest: Rest | null = null, admin: string, ana: string, bob: string;
const PHRASE = "DELETE IMPORTED LEADS";
const q = (u: string, sql: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, p)).rows);
const one = async (u: string, sql: string, p: unknown[] = []) => (await q(u, sql, p))[0];
const adm = (sql: string, p: unknown[] = []) => db.admin.query(sql, p).then((r) => r.rows);
const MAP = { "0": "full_name", "1": "mobile", "2": "email", "3": "programme", "4": "stage", "5": "assignee", "6": "consent", "7": "remarks", "8": "city" };
let seq = 0;
const row = (name: string, o: { mobile?: string; stage?: string } = {}) => [name, o.mobile ?? `9${String(300000000 + ++seq).padStart(9, "0")}`, "", "B.Tech", o.stage ?? "", "", "", "", ""];
const rows = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => row(`${prefix} ${i}`));

async function importBatch(cells: string[][], o: { test?: boolean; source?: string; campaign?: string; assignTo?: string } = {}) {
  const id = (await one(admin, "select public.crm_import_create_batch($1) as id", [JSON.stringify({ file_name: `${o.campaign ?? "file"}.csv`, file_type: "csv", file_size: 1, headers: ["Name", "Mobile"] })])).id as string;
  await q(admin, "select public.crm_import_stage_raw($1,$2)", [id, JSON.stringify(cells.map((r, j) => ({ row_no: j + 2, raw: r })))]);
  await q(admin, "select public.crm_import_configure($1,$2)", [id, JSON.stringify({ mapping: MAP, source_category: o.source ?? "Educational Expo", campaign_name: o.campaign ?? "Expo", admission_year: 2027, duplicate_mode: "MATCH",
    assignment_mode: o.assignTo ? "SINGLE" : "NONE", assign_to: o.assignTo ?? null, override_capacity: true, consent_confirmed: true, is_test: o.test ?? false })]);
  for (;;) {
    const page = (await one(admin, "select public.crm_import_rows_page($1,0,500,'PENDING',true) as r", [id])).r as { row_no: number; raw: string[] }[];
    if (!page.length) break;
    await q(admin, "select public.crm_import_apply_validation($1,$2)", [id, JSON.stringify(page.map((r) => ({ row_no: r.row_no, ...normaliseRow(r.raw, MAP) })))]);
  }
  await q(admin, "select public.crm_import_finalize_validation($1)", [id]);
  for (let i = 0; i < 100; i++) if ((await one(admin, "select public.crm_import_process_chunk($1,100) as r", [id])).r.remaining === 0) return id;
  throw new Error("import did not finish");
}
const leadsOf = (batch: string) => adm("select id, lead_code, full_name, version from public.leads where import_batch_id=$1 order by full_name", [batch]);
const count = async (sql: string, p: unknown[] = []) => (await adm(sql, p))[0].n as number;
const preview = async (batches: string[], u = admin) => (await one(u, "select public.crm_import_cleanup_preview($1::uuid[]) r", [batches])).r;
const execute = (batches: string[], phrase: string, l: number, r: number, u = admin) => q(u, "select public.crm_import_cleanup_execute($1::uuid[],$2,$3,$4) r", [batches, phrase, l, r]).then((x) => x[0].r);
const reasons = (p: any, code: string) => (p.protected.concat(p.manual_review) as any[]).find((x) => x.lead_code === code)?.reasons;

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN"); ana = await createUser(db, "Ana Counsellor", "COUNSELLOR", { capacity: 500 }); bob = await createUser(db, "Bob Counsellor", "COUNSELLOR", { capacity: 500 });
  if (hasPostgrest) rest = await startPostgrest(db);
}, 180_000);
afterAll(async () => { await rest?.stop(); await db?.stop(); });

describe("access: administrators only", () => {
  it("counsellors and anonymous callers are refused by the database for overview, preview and execute", async () => {
    const b = await importBatch(rows("Access Probe", 2), { campaign: "probe" });
    for (const u of [ana]) {
      await expect(q(u, "select public.crm_import_batches_overview()")).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
      await expect(q(u, "select public.crm_import_cleanup_preview($1::uuid[])", [[b]])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
      await expect(q(u, "select public.crm_import_cleanup_execute($1::uuid[],$2,2,0)", [[b], PHRASE])).rejects.toMatchObject({ message: expect.stringMatching(/Administrator permission/) });
    }
    for (const sql of ["select public.crm_import_batches_overview()", "select public.crm_import_cleanup_preview(array[]::uuid[])", "select public.crm_import_cleanup_execute(array[]::uuid[],'x',0,0)"]) {
      await expect(db.anon((c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
      await expect(db.service((c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
    }
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(2);
  });
  it.skipIf(!hasPostgrest)("through PostgREST: admin 200, counsellor refused, anonymous refused", async () => {
    await rest!.reload(db);
    const A = jwt({ sub: admin, role: "authenticated" }), C = jwt({ sub: ana, role: "authenticated" });
    expect((await rest!.rpc("crm_import_batches_overview", {}, A)).status).toBe(200);
    for (const [fn, args] of [["crm_import_batches_overview", {}], ["crm_import_cleanup_preview", { p_batches: [] }], ["crm_import_cleanup_execute", { p_batches: [], p_phrase: PHRASE, p_expected_leads: 0, p_expected_repeats: 0 }]] as const) {
      const r = await rest!.rpc(fn, args, C); expect(r.status, fn).toBeGreaterThanOrEqual(400); expect(JSON.stringify(r.body), fn).toMatch(/Administrator/);
      expect([401, 403], fn).toContain((await rest!.rpc(fn, args, null)).status);
    }
    const bad = await rest!.rpc("crm_import_cleanup_execute", { p_batches: [], p_phrase: "nope", p_expected_leads: 0, p_expected_repeats: 0 }, A);
    expect(bad.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(bad.body)).toMatch(/DELETE IMPORTED LEADS/);
  });
});

describe("import list (Manage Imports)", () => {
  it("lists every batch with live metrics, uploader, classification and cleanup status", async () => {
    const b = await importBatch([...rows("Listed Student", 6), row("Listed Closed", { stage: "Not Interested" })], { assignTo: ana, campaign: "Listing Campaign", source: "Educational Expo" });
    const [first] = await leadsOf(b);
    await adm("update public.leads set first_contacted_at = now() where id=$1", [first.id]);
    const all = (await one(admin, "select public.crm_import_batches_overview() r")).r as any[];
    const m = all.find((x) => x.id === b);
    expect(m).toMatchObject({ file_name: "Listing Campaign.csv", campaign_name: "Listing Campaign", source_category: "Educational Expo", uploaded_by: "Admin One", total_rows: 7, created_count: 7,
      classification: "PRODUCTION", cleanup_status: "NONE", leads_now: 7, assigned_now: 7, unassigned_now: 0, contacted_now: 1, applications_now: 0, confirmed_now: 0, status: "COMPLETED" });
    expect(m.batch_code).toBeTruthy(); expect(all[0].created_at >= all[all.length - 1].created_at).toBe(true);
  });
});

describe("production batch cleanup — what is deleted and what is protected", () => {
  let b: string, codes: Record<string, string>;
  it("preview classifies every lead: clean ones are eligible, genuine activity is protected with a reason, manual changes need review", async () => {
    b = await importBatch(Array.from({ length: 12 }, (_, i) => row(`Prod Student ${String(i).padStart(2, "0")}`)), { assignTo: ana, campaign: "Erroneous Upload" });
    const L = await leadsOf(b); const at = (i: number) => L[i];
    codes = Object.fromEntries(L.map((l, i) => [i, l.lead_code]));
    await q(admin, "select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, p_call_outcome => 'CONNECTED'::public.call_outcome) r", [at(0).id, at(0).version]);             // recorded contact
    await adm("insert into public.follow_ups (lead_id, counsellor_id, type, scheduled_at, status) values ($1,$2,'PHONE_CALL', now() + interval '1 day','PENDING')", [at(1).id, ana]);        // follow-up activity
    await adm("insert into public.applications (lead_id) values ($1)", [at(2).id]);                                                                                                   // application
    await adm("insert into public.admissions (lead_id, status) values ($1,'PENDING')", [at(3).id]);                                                                                   // admission
    const cv = (await adm("insert into public.whatsapp_conversations (lead_id, wa_id) values ($1,'919000000004') returning id", [at(4).id]))[0].id;
    await adm("insert into public.whatsapp_messages (conversation_id, lead_id, direction, body, status) values ($1,$2,'INBOUND','hello','RECEIVED')", [cv, at(4).id]);                        // inbound WhatsApp
    await adm("insert into public.lead_notes (lead_id, author_id, body) values ($1,$2,'Spoke to the parent')", [at(5).id, ana]);                                                       // counsellor note
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: at(6).full_name, mobile: (await adm("select mobile from public.leads where id=$1", [at(6).id]))[0].mobile, admission_year: 2027 })]); // genuine enquiry from another source
    await q(admin, "select public.crm_assign_leads($1::uuid[], $2, 'manual move')", [[at(7).id], bob]);                                                                                  // manual reassignment → review
    const v = (await adm("select version from public.leads where id=$1", [at(8).id]))[0].version;
    await q(admin, "select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, p_stage => 'INTERESTED'::public.lead_stage) r", [at(8).id, v]);                             // status change after import
    const p = await preview([b]);
    expect(p.totals).toMatchObject({ records_originally_imported: 12, leads_in_selected_batches: 12, eligible_leads: 3, eligible_repeat_enquiries: 0, protected: 8, manual_review: 1 });
    expect(reasons(p, codes[0])).toContain("has recorded contact with the student");
    expect(reasons(p, codes[1])).toContain("has counsellor follow-up activity");
    expect(reasons(p, codes[2])).toContain("has an application");
    expect(reasons(p, codes[3])).toContain("has an admission record");
    expect(reasons(p, codes[4])).toContain("has an inbound WhatsApp message");
    expect(reasons(p, codes[5])).toContain("has counsellor notes");
    expect(reasons(p, codes[6])).toContain("has an enquiry from another source or another import");
    expect(reasons(p, codes[7])).toContain("was assigned or reassigned manually");
    expect(reasons(p, codes[8])).toContain("status changed after the import");
    expect(p.totals.leads_remaining_after).toBe((await count("select count(*)::int n from public.leads where deleted_at is null")) - 3);
    expect(p.will_delete).toMatchObject({ leads: 3, repeat_enquiries: 0, enquiries: 3, assignments: 3 });
    expect(p.batches[0]).toMatchObject({ id: b, mode: "PRODUCTION", eligible_leads: 3, protected: 8, manual_review: 1, cleanup_status: "NONE" });
    expect(p.preserved).toMatch(/never touched/);
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(12);                       // previewing deleted nothing
  });
  it("deletes only the eligible leads, keeps every protected lead and the import history, marks the batch PARTIALLY_CLEANED and audits it", async () => {
    const users = await count("select count(*)::int n from public.user_profiles"), auth = await count("select count(*)::int n from auth.users"), settings = await count("select count(*)::int n from public.app_settings");
    const before = await count("select count(*)::int n from public.leads");
    const r = await execute([b], PHRASE, 3, 0);
    expect(r).toMatchObject({ leads_deleted: 3, repeat_enquiries_removed: 0, batches: [{ id: b, cleanup_status: "PARTIALLY_CLEANED", leads_remaining: 9 }] });
    expect(await count("select count(*)::int n from public.leads")).toBe(before - 3);
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(9);
    const batch = (await adm("select cleanup_status, cleaned_by, cleanup_summary, status, total_rows, created_count from public.import_batches where id=$1", [b]))[0];
    expect(batch).toMatchObject({ cleanup_status: "PARTIALLY_CLEANED", cleaned_by: admin, status: "COMPLETED", total_rows: 12, created_count: 12 });
    expect(batch.cleanup_summary).toMatchObject({ leads_deleted: 3, leads_remaining: 9, protected: 8, manual_review: 1 });
    expect(await count("select count(*)::int n from public.import_rows where batch_id=$1", [b])).toBe(12);                       // uploaded-file contents and history untouched
    expect({ users: await count("select count(*)::int n from public.user_profiles"), auth: await count("select count(*)::int n from auth.users"), settings: await count("select count(*)::int n from public.app_settings") }).toEqual({ users, auth, settings });
    const log = (await adm("select details from public.audit_logs where action='IMPORT_BATCHES_CLEANED' and entity_id=$1", [b]))[0];
    expect(log.details).toMatchObject({ leads_deleted: 3 }); expect(JSON.stringify(log.details)).not.toMatch(/Prod Student|@|\+91/);
    // no orphans anywhere
    for (const t of ["lead_enquiries", "lead_assignments", "call_logs", "follow_ups", "lead_status_history", "lead_notes", "lead_activities", "applications", "admissions", "notifications", "consent_records", "whatsapp_messages", "whatsapp_conversations"])
      expect(await count(`select count(*)::int n from public.${t} x where x.lead_id is not null and not exists (select 1 from public.leads l where l.id = x.lead_id)`), t).toBe(0);
    expect(await count("select count(*)::int n from public.duplicate_candidates d where not exists (select 1 from public.leads l where l.id=d.lead_id) or not exists (select 1 from public.leads l where l.id=d.matched_lead_id)")).toBe(0);
  });
  it("repeating the cleanup is idempotent: it reports 'already cleaned' and changes nothing", async () => {
    const before = await count("select count(*)::int n from public.leads");
    expect(await execute([b], PHRASE, 3, 0)).toEqual({ already_cleaned: true, leads_deleted: 0, repeat_enquiries_removed: 0 });
    expect(await execute([b], PHRASE, 0, 0)).toMatchObject({ already_cleaned: true });
    expect(await count("select count(*)::int n from public.leads")).toBe(before);
    expect((await preview([b])).already_cleaned).toBe(true);
  });
});

describe("repeat enquiries and shared students", () => {
  let genuine: string, b1: string;
  it("a pre-existing student who appears in the file is NEVER deleted; only this batch's repeat enquiry is reversed", async () => {
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "META", full_name: "Genuine Gauri", mobile: "+919555123456", email: "gauri@example.org", admission_year: 2027, programme: "MBA" })]);
    genuine = (await adm("select id from public.leads where mobile='+919555123456'"))[0].id;
    await adm("update public.leads set assigned_to=$2 where id=$1", [genuine, bob]);
    b1 = await importBatch([row("Genuine Gauri", { mobile: "9555123456" }), ...rows("Fresh Student", 4)], { campaign: "Repeat Test" });
    expect((await adm("select total_enquiries, import_batch_id, acquisition_source from public.leads where id=$1", [genuine]))[0]).toMatchObject({ total_enquiries: 2, import_batch_id: null, acquisition_source: "META" });
    const p = await preview([b1]);
    expect(p.totals).toMatchObject({ eligible_leads: 4, eligible_repeat_enquiries: 1, protected: 0 });
    expect(p.will_delete).toMatchObject({ leads: 4, repeat_enquiries: 1 });
    expect(p.batches[0]).toMatchObject({ repeat_count: 1, eligible_repeats: 1 });
    const r = await execute([b1], PHRASE, 4, 1);
    expect(r).toMatchObject({ leads_deleted: 4, repeat_enquiries_removed: 1, batches: [{ cleanup_status: "CLEANED_UP", leads_remaining: 0 }] });
    expect((await adm("select total_enquiries, full_name, assigned_to, acquisition_source, version from public.leads where id=$1", [genuine]))[0]).toMatchObject({ total_enquiries: 1, full_name: "Genuine Gauri", assigned_to: bob, acquisition_source: "META" });
    expect(await count("select count(*)::int n from public.lead_enquiries where lead_id=$1", [genuine])).toBe(1);
    expect(await count("select count(*)::int n from public.lead_enquiries where import_batch_id=$1", [b1])).toBe(0);
    expect((await adm("select cleanup_status from public.import_batches where id=$1", [b1]))[0].cleanup_status).toBe("CLEANED_UP");
  });
  it("a lead shared between two imports is protected unless BOTH are selected; selecting both removes it with its repeat enquiry", async () => {
    const p3 = await importBatch([row("Shared Sam", { mobile: "9444000111" }), ...rows("P3 Only", 2)], { campaign: "P3" });
    const p4 = await importBatch([row("Shared Sam", { mobile: "9444000111" }), ...rows("P4 Only", 2)], { campaign: "P4" });
    const only3 = await preview([p3]);
    expect(only3.totals).toMatchObject({ eligible_leads: 2, protected: 1, eligible_repeat_enquiries: 0 });
    expect(JSON.stringify(only3.protected)).toContain("has an enquiry from another source or another import");
    const only4 = await preview([p4]);
    expect(only4.totals).toMatchObject({ eligible_leads: 2, eligible_repeat_enquiries: 1 });              // P4 only added a repeat enquiry to Sam: reversible, Sam stays
    const both = await preview([p3, p4]);
    expect(both.totals).toMatchObject({ eligible_leads: 5, eligible_repeat_enquiries: 0, protected: 0, records_originally_imported: 6 });
    const r = await execute([p3, p4], PHRASE, 5, 0);
    expect(r).toMatchObject({ leads_deleted: 5, batches: expect.arrayContaining([expect.objectContaining({ id: p3, cleanup_status: "CLEANED_UP" }), expect.objectContaining({ id: p4, cleanup_status: "CLEANED_UP" })]) });
    expect(await count("select count(*)::int n from public.leads where mobile='+919444000111'")).toBe(0);
  });
});

describe("confirmation, preview mismatch, concurrency and rollback", () => {
  let b: string;
  it("rejects a wrong phrase and a stale count without deleting anything", async () => {
    b = await importBatch(rows("Guarded Student", 6), { assignTo: ana, campaign: "Guarded" });
    for (const phrase of ["", "delete imported leads", "DELETE IMPORTED LEADS ", "DELETE TEST DATA", "DELETE  IMPORTED LEADS"])
      await expect(execute([b], phrase, 6, 0), phrase).rejects.toMatchObject({ message: expect.stringMatching(/DELETE IMPORTED LEADS/) });
    await expect(execute([b], PHRASE, 5, 0)).rejects.toMatchObject({ message: expect.stringMatching(/changed since the preview/) });
    await expect(execute([b], PHRASE, 6, 1)).rejects.toMatchObject({ message: expect.stringMatching(/changed since the preview/) });
    await expect(execute([], PHRASE, 0, 0)).rejects.toMatchObject({ message: expect.stringMatching(/at least one import/) });
    await expect(execute(["00000000-0000-4000-8000-000000000000"], PHRASE, 1, 0)).rejects.toMatchObject({ message: expect.stringMatching(/Import not found/) });
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(6);
  });
  it("a change after the preview (a counsellor logs a call) is detected and the lead is protected: a fresh preview is required", async () => {
    const [l] = await leadsOf(b);
    await q(ana, "select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, p_call_outcome => 'CONNECTED'::public.call_outcome) r", [l.id, l.version]);
    await expect(execute([b], PHRASE, 6, 0)).rejects.toMatchObject({ message: expect.stringMatching(/changed since the preview \(5 leads/) });
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(6);
  });
  it("a concurrent, not-yet-committed counsellor action blocks the cleanup until it commits, then the lead is protected", async () => {
    const [, l2] = await leadsOf(b);
    const c1 = await db.newClient();
    try {
      await c1.query("begin");
      await c1.query("insert into public.call_logs (lead_id, counsellor_id, outcome) values ($1,$2,'CONNECTED')", [l2.id, ana]);       // holds a lock on the lead, uncommitted
      let settled = false;
      const run = execute([b], PHRASE, 5, 0).then(() => { settled = true; return "ok"; }, (e: Error) => { settled = true; return e.message; });
      await new Promise((r) => setTimeout(r, 600));
      expect(settled).toBe(false);                                                                                                  // waiting on the lock, not racing past it
      await c1.query("commit");
      expect(await run).toMatch(/changed since the preview \(4 leads/);
    } finally { await c1.end(); }
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [b])).toBe(6);
  });
  it("any failure part-way rolls the WHOLE cleanup back", async () => {
    const rb = await importBatch(rows("Rollback Student", 5), { campaign: "Rollback" });
    await adm(`create function public._boom2() returns trigger language plpgsql as $$ begin if old.full_name = 'Rollback Student 3' then raise exception 'boom2'; end if; return old; end $$`);
    await adm("create trigger trg_boom2 before delete on public.leads for each row execute function public._boom2()");
    const before = await count("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.import_batch_id=$1", [rb]);
    await expect(execute([rb], PHRASE, 5, 0)).rejects.toMatchObject({ message: expect.stringMatching(/boom2/) });
    await adm("drop trigger trg_boom2 on public.leads"); await adm("drop function public._boom2()");
    expect(await count("select count(*)::int n from public.leads where import_batch_id=$1", [rb])).toBe(5);
    expect(await count("select count(*)::int n from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.import_batch_id=$1", [rb])).toBe(before);
    expect((await adm("select cleanup_status, cleaned_at from public.import_batches where id=$1", [rb]))[0]).toEqual({ cleanup_status: "NONE", cleaned_at: null });
    expect(await count("select count(*)::int n from public.audit_logs where action='IMPORT_BATCHES_CLEANED' and entity_id=$1", [rb])).toBe(0);
    expect(await execute([rb], PHRASE, 5, 0)).toMatchObject({ leads_deleted: 5 });                                                   // and succeeds once the fault is gone
  });
});

describe("test batches", () => {
  it("a batch marked as test data is removed together with its test call logs, follow-ups and applications; genuine records stay", async () => {
    const t = await importBatch(rows("Fictional Person", 8), { assignTo: ana, campaign: "Fictional 400" });
    const L = await leadsOf(t);
    await q(admin, "select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, p_call_outcome => 'CONNECTED'::public.call_outcome) r", [L[0].id, L[0].version]);
    await adm("insert into public.follow_ups (lead_id, counsellor_id, type, scheduled_at, status) values ($1,$2,'PHONE_CALL', now() + interval '1 day','PENDING')", [L[1].id, ana]);
    await adm("insert into public.applications (lead_id) values ($1)", [L[2].id]);
    await adm("select public._ingest_core($1::jsonb, null, false)", [JSON.stringify({ channel: "WEBSITE", full_name: L[3].full_name, mobile: (await adm("select mobile from public.leads where id=$1", [L[3].id]))[0].mobile, admission_year: 2027 })]);   // a REAL enquiry on one of them
    const cv = (await adm("insert into public.whatsapp_conversations (lead_id, wa_id) values ($1,'919000000777') returning id", [L[4].id]))[0].id;
    await adm("insert into public.whatsapp_messages (conversation_id, lead_id, direction, body, status) values ($1,$2,'INBOUND','real reply','RECEIVED')", [cv, L[4].id]);
    // as a production batch most of them are protected …
    expect((await preview([t])).totals).toMatchObject({ eligible_leads: 3, protected: 5 });
    // … marking it as test data (explicit, audited) lifts only the "genuine work" protections, never the hard ones
    expect((await one(admin, "select public.crm_set_batch_test_flag($1,true) n", [t])).n).toBe(8);
    const p = await preview([t]);
    expect(p.batches[0]).toMatchObject({ mode: "TEST", eligible_leads: 6, protected: 2 });
    expect(p.totals.protected).toBe(2); expect(JSON.stringify(p.protected)).toMatch(/enquiry from another source/); expect(JSON.stringify(p.protected)).toMatch(/inbound WhatsApp/);
    expect(p.will_delete).toMatchObject({ leads: 6, call_logs: 1, follow_ups: 1, applications: 1 });
    const r = await execute([t], PHRASE, 6, 0);
    expect(r).toMatchObject({ leads_deleted: 6, batches: [{ cleanup_status: "PARTIALLY_CLEANED", leads_remaining: 2 }] });
    expect((await adm("select name from (select full_name as name from public.leads where import_batch_id=$1) x order by 1", [t])).length).toBe(2);
    // an unflagged lead inside a test batch is never deleted
    const only = await importBatch(rows("Half Flagged", 3), { test: true, campaign: "Half" });
    await adm("update public.leads set is_synthetic=false where id=(select id from public.leads where import_batch_id=$1 order by full_name limit 1)", [only]);
    expect((await preview([only])).totals).toMatchObject({ eligible_leads: 2, protected: 1 });
    expect(JSON.stringify((await preview([only])).protected)).toContain("not flagged as test data");
  });
  it("test and production batches can be selected together: each follows its own rule", async () => {
    const tb = await importBatch(rows("Mixed Test", 3), { test: true, campaign: "MixT" }), pb = await importBatch(rows("Mixed Prod", 3), { campaign: "MixP" });
    const p = await preview([tb, pb]);
    expect(p.batches.map((x: any) => x.mode).sort()).toEqual(["PRODUCTION", "TEST"]); expect(p.totals.eligible_leads).toBe(6);
    expect(await execute([tb, pb], PHRASE, 6, 0)).toMatchObject({ leads_deleted: 6 });
  });
});

describe("dashboard reconciliation after cleanup", () => {
  it("when every imported record is removed the dashboard returns to zero for admins and counsellors, and nothing unrelated is touched", async () => {
    const fresh = await startDb();
    try {
      const a = await createUser(fresh, "Admin Zero", "ADMIN"), c = await createUser(fresh, "Counsellor Zero", "COUNSELLOR", { capacity: 500 });
      const prevDb = db; db = fresh; const prevAdmin = admin; admin = a;
      try {
        const b1 = await importBatch([...rows("Zero A", 15), row("Zero Closed", { stage: "Not Interested" })], { assignTo: c, campaign: "Z1" });
        const b2 = await importBatch(rows("Zero B", 10), { campaign: "Z2" });
        const stats = async (u: string, scope = "ALL") => (await one(u, "select public.crm_dashboard_stats('2000-01-01','2100-01-01',$1) s", [scope])).s;
        expect((await stats(a)).total_unique).toBe(26); expect((await stats(c)).total_unique).toBe(16);
        expect((await stats(a)).current_assigned + (await stats(a)).current_unassigned_open + (await stats(a)).current_unassigned_closed).toBe(26);
        expect(await execute([b1, b2], PHRASE, 26, 0)).toMatchObject({ leads_deleted: 26 });
        for (const u of [a, c]) {
          const s = await stats(u);
          expect(s).toMatchObject({ total_unique: 0, total_enquiries: 0, current_assigned: 0, current_unassigned_open: 0, current_unassigned_closed: 0, current_open: 0, current_closed: 0, assignment_events: 0, applications: 0, confirmed: 0 });
          const nav = (await one(u, "select public.crm_nav_counts() s")).s; delete nav.unread_notifications;                       // own notifications are not lead data
          expect(Object.values(nav).every((v) => v === 0)).toBe(true);
        }
        const ch = (await one(a, "select public.crm_chart_data('2000-01-01','2100-01-01','ALL') s")).s;
        expect(ch.funnel.every((f: any) => f.count === 0)).toBe(true);
        expect(((await one(a, "select public.crm_source_analytics('2000-01-01','2100-01-01','ALL') s")).s as any[]).reduce((n, r) => n + r.unique_leads, 0)).toBe(0);
        const team = (await one(a, "select public.crm_team_performance('2000-01-01','2100-01-01','ALL') s")).s as any[];
        expect(team.find((t) => t.id === c)).toMatchObject({ leads_assigned: 0, contact_attempts: 0 });
        // history is preserved
        const overview = (await one(a, "select public.crm_import_batches_overview() r")).r as any[];
        expect(overview.map((o) => [o.cleanup_status, o.leads_now, o.created_count]).sort()).toEqual([["CLEANED_UP", 0, 10], ["CLEANED_UP", 0, 16]].sort());
        expect(await count("select count(*)::int n from public.import_batches")).toBe(2);
        expect(await count("select count(*)::int n from public.user_profiles")).toBe(2);
      } finally { db = prevDb; admin = prevAdmin; }
    } finally { await fresh.stop(); }
  }, 120_000);
  it("the realtime publication carries leads and import_batches so open dashboards refresh on their own", async () => {
    const pub = (await adm("select tablename from pg_publication_tables where pubname='supabase_realtime'")).map((r: any) => r.tablename);
    for (const t of ["leads", "import_batches", "follow_ups", "lead_status_history"]) expect(pub).toContain(t);
  });
  it("migration 0014 can be re-run without changing data or grants", async () => {
    const sql = (await import("node:fs")).readFileSync("supabase/migrations/0014_import_batch_management.sql", "utf8");
    const n = await count("select count(*)::int n from public.leads");
    await db.admin.query(sql); await db.admin.query(sql);
    expect(await count("select count(*)::int n from public.leads")).toBe(n);
    expect((await adm("select has_function_privilege('authenticated','public.crm_import_cleanup_execute(uuid[],text,integer,integer)','execute') a, has_function_privilege('anon','public.crm_import_cleanup_execute(uuid[],text,integer,integer)','execute') n"))[0]).toEqual({ a: true, n: false });
    const text = sql.replace(/--.*$/gm, ""); expect(text).not.toMatch(/truncate|cron\.|vault\.|auth\.users|disable row level security|grant execute on all functions|(?<![a-z])to (anon|public)\b/i);
  });
});

describe("the read-only verification script for 0014", () => {
  it("is all ok on a migrated database and flags the missing pieces on a database that stops at 0013", async () => {
    const sql = (await import("node:fs")).readFileSync("docs/sql/verify_0014.sql", "utf8");
    const old = await startDb({ upTo: "0013" });
    try {
      const good = (await adm(sql)); expect(good.length).toBe(4 + 4 + 5); expect(good.every((r: any) => r.ok === true)).toBe(true);
      const bad = (await old.admin.query(sql)).rows; expect(bad.filter((r: any) => r.ok === false).length).toBe(3 + 4);                 // 3 functions + 4 columns missing (helpers do not exist yet, which is fine)
      expect(bad.filter((r: any) => r.kind !== "helper_not_exposed" && r.ok === false).map((r: any) => r.item)).toEqual(expect.arrayContaining(["crm_import_cleanup_execute(p_batches uuid[], p_phrase text, p_expected_leads integer, p_expected_repeats integer)", "import_batches.cleanup_status"]));
      expect(sql).not.toMatch(/^\s*(insert|update|delete|drop|alter|grant|revoke|truncate|create)\b/im);
      // the in-app compatibility report names the migration that is missing
      const A = await createUser(old, "Compat Admin", "ADMIN");
      const rep = (await old.as(A, async (c) => (await c.query("select public.crm_schema_compat() r")).rows[0].r));
      expect(rep.ok).toBe(true);                                       // 0013 database + 0013 report: complete for that level
      const full = (await db.as(admin, async (c) => (await c.query("select public.crm_schema_compat() r")).rows[0].r));
      expect(full).toMatchObject({ ok: true, missing: [], latest_migration: "0014_import_batch_management.sql" });
      await db.admin.query("alter table public.import_batches rename column cleanup_status to cleanup_status_off");
      const broken = (await db.as(admin, async (c) => (await c.query("select public.crm_schema_compat() r")).rows[0].r));
      await db.admin.query("alter table public.import_batches rename column cleanup_status_off to cleanup_status");
      expect(broken.ok).toBe(false); expect(broken.missing).toEqual([expect.objectContaining({ kind: "column", name: "import_batches.cleanup_status", migration: "0014_import_batch_management.sql" })]);
    } finally { await old.stop(); }
  }, 120_000);
});
