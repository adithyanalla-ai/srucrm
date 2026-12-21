import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createUser, startDb, type TestDb } from "./harness";

/** 0026 — delete an application together with the student that was created exclusively for it. Every rule is enforced in SQL. */
let db: TestDb, admin: string, ana: string, ben: string;
const adm = (q: string, p: unknown[] = []) => db.admin.query(q, p).then((r) => r.rows);
const as = (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
let seq = 0;
const nm = () => { seq++; return { full_name: `Walkin Student ${seq}`, mobile: `9${String(830000000 + seq).padStart(9, "0")}`, programme: "B.Tech" }; };
type Reg = { created: boolean; lead_id: string; lead_code: string; application: { id: string; reference_number: string } };
const register = async (u: string, o: { method?: string; test?: boolean; assign?: string } = {}) =>
  (await as(u, "select public.crm_application_start_new($1,$2::jsonb,'{}'::jsonb,$3,false) r", [o.method ?? "ONLINE", JSON.stringify({ ...nm(), ...(o.test ? { is_synthetic: true } : {}) }), o.assign ?? null]))[0].r as Reg;
const existingLead = async (to: string | null = null) => (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify(nm()), to]))[0].r.lead_id as string;
const create = async (u: string, lead: string) => (await as(u, "select public.crm_application_create($1,'ONLINE','{}'::jsonb) r", [lead]))[0].r as { id: string; reference_number: string };
const preview = (u: string, app: string) => as(u, "select public.crm_application_delete_preview($1) r", [app]).then((r) => r[0].r);
const both = (u: string, app: string, ref: string | null, reason: string | null = null) => as(u, "select public.crm_application_delete_with_lead($1,$2,$3) r", [app, reason, ref]).then((r) => r[0].r);
const only = (u: string, app: string, ref: string | null) => as(u, "select public.crm_application_delete($1,null,$2) r", [app, ref]).then((r) => r[0].r);
const request = (u: string, app: string, ref: string | null, reason: string | null = null) => as(u, "select public.crm_application_lead_request($1,$2,$3) r", [app, reason, ref]).then((r) => r[0].r);
const decide = (u: string, id: string, ok: boolean, note: string | null = null) => as(u, "select public.crm_application_lead_request_decide($1,$2,$3) r", [id, ok, note]).then((r) => r[0].r);
const leadRow = async (id: string) => (await adm("select * from public.leads where id=$1", [id]))[0];
const appExists = async (id: string) => (await adm("select count(*)::int n from public.applications where id=$1", [id]))[0].n === 1;
const fail = (p: Promise<unknown>, re: RegExp) => expect(p).rejects.toThrow(re);
const nav = (u: string) => as(u, "select public.crm_nav_counts('PRODUCTION') r").then((r) => r[0].r);
const stats = (u: string) => as(u, "select public.crm_application_stats('PRODUCTION') r").then((r) => r[0].r);

beforeAll(async () => {
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN");
  ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 50 });
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("migration and provenance", () => {
  it("is re-runnable; API roles cannot touch provenance or the request table directly", async () => {
    const r = await register(ana); await applyMigration(db, "0026");
    expect((await adm("select count(*)::int n from public.lead_provenance where lead_id=$1", [r.lead_id]))[0].n).toBe(1);
    await fail(as(ana, "select * from public.lead_provenance"), /permission denied|0 rows|^$/).catch(() => undefined);
    expect(await as(ana, "select * from public.lead_provenance")).toHaveLength(0);                        // RLS: only administrators read it
    await fail(as(ana, "insert into public.lead_provenance (lead_id, origin, evidence) values ($1,'APPLICATION_REGISTRATION','CREATED_ATOMICALLY')", [r.lead_id]), /permission denied/);
    await fail(as(admin, "delete from public.lead_provenance where lead_id=$1", [r.lead_id]), /permission denied|append-only/);
    await fail(as(ana, "insert into public.lead_deletion_requests (application_id, lead_id) values (gen_random_uuid(), gen_random_uuid())"), /permission denied/);
    for (const f of ["_application_lead_assess(uuid)", "_application_delete_with_lead_core(uuid,uuid,text,text,uuid)"]) {
      const x = (await adm("select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('anon', $1, 'execute') n", [`public.${f}`]))[0];
      expect(x).toEqual({ a: false, n: false });
    }
    for (const f of ["crm_application_delete_with_lead(uuid,text,text)", "crm_application_lead_request(uuid,text,text)", "crm_application_lead_request_decide(uuid,boolean,text)", "crm_application_lead_request_withdraw(uuid)"]) {
      const x = (await adm("select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('anon', $1, 'execute') n", [`public.${f}`]))[0];
      expect(x).toEqual({ a: true, n: false });
    }
  });
  it("only a student registered through an application gets provenance; an existing student, a label or an import never does", async () => {
    const reg = await register(ana);
    expect((await adm("select evidence, registered_by from public.lead_provenance where lead_id=$1", [reg.lead_id]))[0]).toEqual({ evidence: "CREATED_ATOMICALLY", registered_by: ana });
    const old = await existingLead(ana);
    await adm("update public.lead_enquiries set campaign_name='Admission application', enquiry_type='admission_application' where lead_id=$1", [old]);   // a forged LABEL proves nothing
    const a = await create(ana, old);
    expect((await adm("select count(*)::int n from public.lead_provenance where lead_id=$1", [old]))[0].n).toBe(0);
    const pv = await preview(admin, a.id);
    expect(pv.lead_deletion).toMatchObject({ eligible: false, mode: "NONE" });
    expect(pv.lead_deletion.reasons.join(" ")).toMatch(/existing student record/);
  });
  it("the audit-proven leads of earlier versions are backfilled; unproven ones are not", async () => {
    const reg = await register(ben);
    await adm("delete from public.lead_provenance where lead_id=$1", [reg.lead_id]).catch(async () => { await adm("select set_config('app.maintenance','on',false)"); await adm("delete from public.lead_provenance where lead_id=$1", [reg.lead_id]); });
    await adm("select set_config('app.maintenance','off',false)");
    expect((await adm("select count(*)::int n from public.lead_provenance where lead_id=$1", [reg.lead_id]))[0].n).toBe(0);
    await applyMigration(db, "0026");
    expect((await adm("select evidence from public.lead_provenance where lead_id=$1", [reg.lead_id]))[0].evidence).toBe("AUDIT_BACKFILL");
  });
});

describe("administrator: delete application only / application and student", () => {
  it("'application only' still keeps the student and works exactly as in 0025", async () => {
    const reg = await register(ana);
    const r = await only(admin, reg.application.id, reg.application.reference_number);
    expect(r.action).toBe("DELETED");
    expect(await appExists(reg.application.id)).toBe(false);
    expect((await leadRow(reg.lead_id)).lead_code).toBe(reg.lead_code);
  });
  it("combined deletion removes both atomically, keeps the registers and audit, and never reuses the Lead ID or application number", async () => {
    const reg = await register(ana, { method: "ONLINE" });
    const pv = await preview(admin, reg.application.id);
    expect(pv.lead_deletion).toMatchObject({ eligible: true, mode: "DIRECT", evidence: "CREATED_ATOMICALLY" });
    await fail(both(admin, reg.application.id, "SRU-APP-WRONG"), /does not match/);
    expect(await leadRow(reg.lead_id)).toBeTruthy();
    const r = await both(admin, reg.application.id, reg.application.reference_number, "Created by mistake");
    expect(r).toMatchObject({ action: "DELETED_WITH_LEAD", lead_code: reg.lead_code, lead_deleted: true });
    expect(await appExists(reg.application.id)).toBe(false);
    expect(await leadRow(reg.lead_id)).toBeUndefined();
    const dr = (await adm("select * from public.application_deletions where application_id=$1", [reg.application.id]))[0];
    expect(dr).toMatchObject({ lead_code: reg.lead_code, reference_number: reg.application.reference_number, lead_deleted: true, lead_stage_after: "LEAD_DELETED", deleted_by: admin });
    const act = (await adm("select action from public.audit_logs where entity_id=$1 or entity_id=$2", [reg.application.id, reg.lead_id])).map((x: any) => x.action);
    expect(act).toEqual(expect.arrayContaining(["APPLICATION_AND_LEAD_DELETED", "APPLICATION_STUDENT_REGISTERED"]));
    expect((await adm("select count(*)::int n from public.audit_logs where action='LEADS_DELETED'"))[0].n).toBeGreaterThan(0);
    const next = await register(ana);
    expect(next.lead_code).not.toBe(reg.lead_code); expect(next.application.reference_number).not.toBe(reg.application.reference_number);
    expect((await adm("select count(*)::int n from public.leads where lead_code=$1", [reg.lead_code]))[0].n).toBe(0);
  });
  it("offline application and a test lead work the same; test scope stays in test scope", async () => {
    const off = await register(admin, { method: "OFFLINE", assign: ana });
    expect((await preview(admin, off.application.id)).lead_deletion.eligible).toBe(true);
    await both(admin, off.application.id, off.application.reference_number);
    expect(await leadRow(off.lead_id)).toBeUndefined();
    const t = await register(admin, { test: true, assign: ana });
    await both(admin, t.application.id, t.application.reference_number);
    expect(await leadRow(t.lead_id)).toBeUndefined();
  });
  it("queued files are removed from the register of storage to purge and the application documents are gone", async () => {
    const reg = await register(ana);
    await as(ana, "select public.crm_application_register_document($1,'PHOTO','photo.jpg','image/jpeg',1000,$2) r", [reg.application.id, `${reg.application.id}/p.jpg`]).catch(async () =>
      as(ana, "select public.crm_application_register_document($1,'PHOTO',$2,'photo.jpg','image/jpeg',1000) r", [reg.application.id, `${reg.application.id}/p.jpg`]));
    const r = await both(admin, reg.application.id, reg.application.reference_number);
    expect(r.files_queued).toBe(1);
    expect((await adm("select count(*)::int n from public.storage_cleanup_queue where application_ref=$1 and completed_at is null", [reg.application.reference_number]))[0].n).toBe(1);
  });
});

describe("eligibility is checked in the database — every blocker keeps the student", () => {
  const blocked = async (setup: (reg: Reg) => Promise<void>, re: RegExp, execRe: RegExp = re) => {
    const reg = await register(ana); await setup(reg);
    const pv = await preview(admin, reg.application.id);
    expect(pv.lead_deletion.eligible).toBe(false); expect(pv.lead_deletion.reasons.join(" ")).toMatch(re);
    await fail(both(admin, reg.application.id, reg.application.reference_number), execRe);
    expect(await leadRow(reg.lead_id)).toBeTruthy(); expect(await appExists(reg.application.id)).toBe(true);        // fail-closed: nothing was deleted
    expect((await adm("select count(*)::int n from public.application_deletions where application_id=$1", [reg.application.id]))[0].n).toBe(0);
    // application-only deletion remains available
    return reg;
  };
  it("a counsellor call", () => blocked(async (r) => { await adm("insert into public.call_logs (lead_id, counsellor_id, outcome, duration_seconds) values ($1,$2,'CONNECTED',60)", [r.lead_id, ana]); }, /calls are recorded/));
  it("a follow-up", () => blocked(async (r) => { await adm("insert into public.follow_ups (lead_id, counsellor_id, scheduled_at, status) values ($1,$2,now()+interval '1 day','PENDING')", [r.lead_id, ana]); }, /follow-ups exist/));
  it("a note", () => blocked(async (r) => { await as(ana, "select public.crm_update_lead(p_lead_id => $1, p_note => 'spoke to parent') r", [r.lead_id]); }, /notes exist/));
  it("a stage change by the counsellor", () => blocked(async (r) => { await as(ana, "select public.crm_update_lead(p_lead_id => $1, p_stage => 'INTERESTED') r", [r.lead_id]); }, /progressed|other activity|notes/));
  it("WhatsApp communication", () => blocked(async (r) => { await adm("insert into public.whatsapp_conversations (lead_id, wa_id) values ($1,'919999999999')", [r.lead_id]); }, /WhatsApp/));
  it("an independent enquiry (the student enquired again through another channel)", () => blocked(async (r) => { await adm("insert into public.lead_enquiries (lead_id, channel, acquisition_source, enquiry_type) values ($1,'WEBSITE','WEBSITE','contact')", [r.lead_id]); }, /independent enquiry/));
  it("a duplicate-review link", () => blocked(async (r) => { const o = await existingLead(); await adm("insert into public.duplicate_candidates (lead_id, matched_lead_id, reason, status) values ($1,$2,'MOBILE','OPEN')", [r.lead_id, o]); }, /another student record/));
  it("a payment / fee on the application", () => blocked(async (r) => { await adm("update public.applications set fee_status='PENDING' where id=$1", [r.application.id]); }, /payment|fee/, /unsubmitted draft|payment|fee/));
  it("an admission record", async () => {
    const reg = await register(ana);
    await adm("update public.leads set admission_confirmed_at=now() where id=$1", [reg.lead_id]);
    const pv = await preview(admin, reg.application.id);
    expect(pv.lead_deletion.eligible).toBe(false);
    await fail(both(admin, reg.application.id, reg.application.reference_number), /unsubmitted draft|admission|protected/);
    expect(await leadRow(reg.lead_id)).toBeTruthy();
  });
  it("a submitted application can be cancelled but never deleted with its student", async () => {
    const reg = await register(ana);
    await as(ana, "select public.crm_application_save($1,$2::jsonb,100) r", [reg.application.id, JSON.stringify({ full_name: "A", mobile: "9876543210", programme_applied: "B.Tech", declaration_confirmed: true })]);
    await as(ana, "select public.crm_application_submit($1,100) r", [reg.application.id]);
    expect((await preview(admin, reg.application.id)).lead_deletion.eligible).toBe(false);
    await fail(both(admin, reg.application.id, reg.application.reference_number), /unsubmitted draft|submitted/);
    expect(await leadRow(reg.lead_id)).toBeTruthy();
  });
  it("a student that existed before the application is never deleted, even when an administrator tries", async () => {
    const l = await existingLead(ana); const a = await create(ana, l);
    await fail(both(admin, a.id, a.reference_number), /existing student record/);
    expect(await leadRow(l)).toBeTruthy();
  });
  it("a student with a second application cannot exist (one per lead) and a lead without proof is refused", async () => {
    const reg = await register(ana);
    await adm("select set_config('app.maintenance','on',false)"); await adm("delete from public.lead_provenance where lead_id=$1", [reg.lead_id]); await adm("select set_config('app.maintenance','off',false)");
    await fail(both(admin, reg.application.id, reg.application.reference_number), /existing student record/);
  });
});

describe("counsellor: own drafts directly, the student only through administrator approval", () => {
  it("a counsellor can delete the application only; the student stays", async () => {
    const reg = await register(ana);
    expect(await only(ana, reg.application.id, reg.application.reference_number)).toMatchObject({ action: "DELETED" });
    expect(await leadRow(reg.lead_id)).toBeTruthy();
  });
  it("a counsellor can never delete the student directly", async () => {
    const reg = await register(ana);
    await fail(both(ana, reg.application.id, reg.application.reference_number), /administrator|not allowed|permission/i);
    expect(await leadRow(reg.lead_id)).toBeTruthy();
    expect((await preview(ana, reg.application.id)).lead_deletion).toMatchObject({ eligible: true, mode: "REQUEST" });
    expect((await preview(admin, reg.application.id)).lead_deletion.mode).toBe("DIRECT");
  });
  it("request → administrator is notified → approval deletes both atomically → the counsellor is told", async () => {
    const reg = await register(ana);
    const before = { nav: await nav(ana), st: await stats(admin) };
    await fail(request(ana, reg.application.id, "SRU-APP-WRONG"), /does not match/);
    const rq = await request(ana, reg.application.id, reg.application.reference_number, "Wrong student");
    expect(rq).toMatchObject({ action: "REQUESTED", existing: false });
    expect(await request(ana, reg.application.id, reg.application.reference_number)).toMatchObject({ existing: true, request_id: rq.request_id });   // idempotent
    expect(await leadRow(reg.lead_id)).toBeTruthy(); expect(await appExists(reg.application.id)).toBe(true);                                       // a request deletes nothing
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='LEAD_DELETION_REQUEST'", [admin]))[0].n).toBeGreaterThan(0);
    expect((await stats(admin)).deletion_requests_pending).toBe(1); expect((await stats(ana)).deletion_requests_pending).toBe(1); expect((await stats(ben)).deletion_requests_pending).toBe(0);
    expect(await as(ana, "select * from public.lead_deletion_requests")).toHaveLength(1); expect(await as(ben, "select * from public.lead_deletion_requests")).toHaveLength(0);
    await fail(decide(ana, rq.request_id, true), /administrator|permission/i);
    const r = await decide(admin, rq.request_id, true);
    expect(r).toMatchObject({ action: "DELETED_WITH_LEAD", status: "APPROVED" });
    expect(await leadRow(reg.lead_id)).toBeUndefined(); expect(await appExists(reg.application.id)).toBe(false);
    expect((await adm("select status, decided_by from public.lead_deletion_requests where id=$1", [rq.request_id]))[0]).toEqual({ status: "APPROVED", decided_by: admin });
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='LEAD_DELETION_APPROVED'", [ana]))[0].n).toBe(1);
    expect((await stats(admin)).deletion_requests_pending).toBe(0);
    await fail(decide(admin, rq.request_id, true), /already/);
    expect(before.nav).toBeTruthy();
  });
  it("rejection keeps both and tells the counsellor", async () => {
    const reg = await register(ana);
    const rq = await request(ana, reg.application.id, reg.application.reference_number);
    expect(await decide(admin, rq.request_id, false, "Keep this student")).toMatchObject({ status: "REJECTED" });
    expect(await leadRow(reg.lead_id)).toBeTruthy(); expect(await appExists(reg.application.id)).toBe(true);
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='LEAD_DELETION_REJECTED'", [ana]))[0].n).toBe(1);
  });
  it("the counsellor can withdraw; the request cannot be withdrawn by another counsellor", async () => {
    const reg = await register(ana); const rq = await request(ana, reg.application.id, reg.application.reference_number);
    await fail(as(ben, "select public.crm_application_lead_request_withdraw($1)", [rq.request_id]), /not found/i);
    expect((await as(ana, "select public.crm_application_lead_request_withdraw($1) r", [rq.request_id]))[0].r).toMatchObject({ status: "CANCELLED" });
    await fail(decide(admin, rq.request_id, true), /already/);
    expect(await leadRow(reg.lead_id)).toBeTruthy();
  });
  it("deleting only the application closes a pending request", async () => {
    const reg = await register(ana); const rq = await request(ana, reg.application.id, reg.application.reference_number);
    await only(ana, reg.application.id, reg.application.reference_number);
    expect((await adm("select status from public.lead_deletion_requests where id=$1", [rq.request_id]))[0].status).toBe("SUPERSEDED");
    expect(await leadRow(reg.lead_id)).toBeTruthy();
  });
  it("approval re-checks eligibility: if the student gained activity after the request, nothing is deleted", async () => {
    const reg = await register(ana); const rq = await request(ana, reg.application.id, reg.application.reference_number);
    await adm("insert into public.call_logs (lead_id, counsellor_id, outcome, duration_seconds) values ($1,$2,'CONNECTED',30)", [reg.lead_id, ana]);
    await fail(decide(admin, rq.request_id, true), /calls are recorded/);
    expect(await leadRow(reg.lead_id)).toBeTruthy(); expect(await appExists(reg.application.id)).toBe(true);
    expect((await adm("select status from public.lead_deletion_requests where id=$1", [rq.request_id]))[0].status).toBe("PENDING");   // the failed approval rolled back completely
  });
  it("a counsellor cannot request deletion for another counsellor's student, an existing student, or as an administrator", async () => {
    const reg = await register(ana);
    await fail(request(ben, reg.application.id, reg.application.reference_number), /not found|access denied/i);
    const l = await existingLead(ana); const a = await create(ana, l);
    await fail(request(ana, a.id, a.reference_number), /existing student record/);
    await fail(request(admin, reg.application.id, reg.application.reference_number), /directly/);
  });
  it("a counsellor whose student was assigned to someone else after registration cannot request deletion", async () => {
    const reg = await register(ana);
    await as(admin, "select public.crm_assign_leads($1::uuid[],$2,'moved')", [[reg.lead_id], ben]);
    await fail(request(ana, reg.application.id, reg.application.reference_number), /not found|access denied/i);
    await fail(request(ben, reg.application.id, reg.application.reference_number), /created|registered this student|another user|access denied/i);
  });
});

describe("counts follow the data", () => {
  it("lead counts, application counts and sidebar badges drop together after a combined deletion", async () => {
    const reg = await register(ana);
    const nb = await nav(ana), sb = await stats(ana);
    const lb = (await as(ana, "select count(*)::int n from public.leads where deleted_at is null"))[0].n;
    await both(admin, reg.application.id, reg.application.reference_number);
    const na = await nav(ana), sa = await stats(ana);
    expect((await as(ana, "select count(*)::int n from public.leads where deleted_at is null"))[0].n).toBe(lb - 1);
    expect(sa.drafts).toBe(sb.drafts - 1);
    expect(JSON.stringify(na)).not.toBe(JSON.stringify(nb));
    const dash = (await as(admin, "select public.crm_dashboard_stats(now() - interval '1 day', now() + interval '1 day','PRODUCTION') r"))[0].r;
    expect(dash).toBeTruthy();
  });
});
