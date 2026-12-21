import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

let db: TestDb, admin: string, ana: string, ben: string;
const adm = (q: string, p: unknown[] = []) => db.admin.query(q, p).then((r) => r.rows);
const as = (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
const n = async (q: string, p: unknown[] = []) => (await adm(q, p))[0].n as number;
let seq = 0;
const mk = async (o: { test?: boolean; to?: string } = {}) => {
  const r = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: `Student ${++seq}`, mobile: `9${String(810000000 + seq).padStart(9, "0")}`, programme: "B.Tech" }), o.to ?? null]))[0].r;
  if (o.test) await adm("update public.leads set is_synthetic = true where id=$1", [r.lead_id]);
  return r.lead_id as string;
};
const create = async (u: string, lead: string, method = "ONLINE", data: object = {}) => (await as(u, "select public.crm_application_create($1,$2,$3::jsonb) r", [lead, method, JSON.stringify(data)]))[0].r;
const stage = async (lead: string) => (await adm("select stage from public.leads where id=$1", [lead]))[0].stage as string;
const FULL = { full_name: "A", mobile: "9876543210", programme_applied: "B.Tech", declaration_confirmed: true };
const fail = async (p: Promise<unknown>, re: RegExp) => { await expect(p).rejects.toThrow(re); };

beforeAll(async () => {
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN");
  ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 50 });
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("migration", () => {
  it("applies and the compat check is ok", async () => { const r = (await as(admin, "select public.crm_schema_compat() r"))[0].r; expect(r.missing).toEqual([]); expect(r.ok).toBe(true); expect(r.latest_migration).toMatch(/^00(19|20)/); });
  it("functions are authenticated-only; helpers are not callable; documents bucket is private", async () => {
    const rows = await adm(`select proname, has_function_privilege('anon', oid,'execute') an, has_function_privilege('authenticated', oid,'execute') a, has_function_privilege('service_role', oid,'execute') s from pg_proc where pronamespace='public'::regnamespace and (proname like 'crm_application_%' or proname in ('_next_application_no','_app_event','_app_lead_submitted'))`);
    expect(rows.length).toBe(20);                                                                  // + delete preview / delete / cancel (0025) + delete-with-student, request, decide, withdraw (0026)
    for (const r of rows) { expect(r.an, r.proname).toBe(false); expect(r.s, r.proname).toBe(false); expect(r.a, r.proname).toBe(r.proname.startsWith("crm_")); }
    const hasStorage = (await adm("select to_regclass('storage.buckets') r"))[0].r; if (hasStorage) expect((await adm("select public from storage.buckets where id='application-documents'"))[0]?.public ?? false).toBe(false);
  });
});

describe("verify_0019.sql", () => {
  it("every check (that does not need Supabase Storage) returns ok = true", async () => {
    const v = (await import("node:fs")).readFileSync(new URL("../../docs/sql/verify_0019.sql", import.meta.url), "utf8");
    const parts = v.split(/;\s*\n/).filter((x) => /select/i.test(x) && !/storage\./.test(x));
    expect(parts.length).toBeGreaterThanOrEqual(7);
    for (const q of parts) { const r = (await as(admin, q.replace(/^--.*$/gm, ""))); expect(r[0].ok, q.slice(0, 90)).toBe(true); }
  });
});

describe("verify_0020.sql", () => {
  it("runs with no app login and every check returns ok = true", async () => {
    const v = (await import("node:fs")).readFileSync(new URL("../../docs/sql/verify_0020.sql", import.meta.url), "utf8");
    const parts = v.split(/;\s*\n/).filter((x) => /select/i.test(x));
    expect(parts.length).toBe(7);
    for (const q of parts) { const r = await adm(q.replace(/^--.*$/gm, "")); expect(r[0].ok, q.slice(0, 90)).toBe(true); }
  });
});

describe("creation", () => {
  it("assigns SRU-APP-2027-000001-style numbers, idempotently, permanently", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l); expect(a.reference_number).toMatch(/^SRU-APP-2027-\d{6}$/); expect(a.existing).toBe(false);
    const again = await create(ana, l, "OFFLINE"); expect(again.id).toBe(a.id); expect(again.existing).toBe(true); expect(again.reference_number).toBe(a.reference_number);
    expect(await n("select count(*)::int n from public.applications where lead_id=$1", [l])).toBe(1);
    await fail(adm("update public.applications set reference_number='X' where id=$1", [a.id]), /./);
  });
  it("concurrent creation across leads yields unique numbers; same lead yields one row", async () => {
    const leads = await Promise.all(Array.from({ length: 8 }, () => mk({ to: ana })));
    const res = await Promise.all(leads.map((l) => create(ana, l)));
    expect(new Set(res.map((r) => r.reference_number)).size).toBe(8);
    const one = await mk({ to: ana }); const dup = await Promise.all([create(ana, one), create(ana, one), create(admin, one)]);
    expect(new Set(dup.map((r) => r.id)).size).toBe(1); expect(await n("select count(*)::int n from public.applications where lead_id=$1", [one])).toBe(1);
  });
  it("online creation starts the lead stage; offline does not", async () => {
    const a = await mk({ to: ana }), b = await mk({ to: ana }); await create(ana, a, "ONLINE"); await create(ana, b, "OFFLINE");
    expect(await stage(a)).toBe("APPLICATION_STARTED"); expect(await stage(b)).not.toBe("APPLICATION_STARTED");
  });
  it("counsellors only create for assigned leads; admins for any; bad method rejected", async () => {
    const l = await mk({ to: ben });
    await fail(create(ana, l), /access denied/i); expect((await create(admin, l)).id).toBeTruthy();
    await fail(create(admin, await mk(), "PAPER"), /online or offline/i);
  });
});

describe("draft and submit", () => {
  it("saves and resumes data, conflicts on a stale version, and submits idempotently with a frozen snapshot", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    const s1 = (await as(ana, "select public.crm_application_save($1,$2::jsonb,40,null) r", [a.id, JSON.stringify({ full_name: "A", mobile: "9876543210", programme_applied: "B.Tech", declaration_confirmed: true, gender: "FEMALE", whatsapp_same_as_mobile: true })]))[0].r;
    const s2 = (await as(ana, "select public.crm_application_save($1,$2::jsonb,50,$3) r", [a.id, JSON.stringify({ city_village: "Raipur" }), s1.data_version]))[0].r; expect(s2.data_version).toBe(s1.data_version + 1);
    await fail(as(ana, "select public.crm_application_save($1,$2::jsonb,50,$3)", [a.id, "{}", s1.data_version]), /version_conflict/);
    const row = (await adm("select form_data from public.applications where id=$1", [a.id]))[0].form_data; expect(row).toMatchObject({ gender: "FEMALE", whatsapp_same_as_mobile: true, city_village: "Raipur" });
    const sub = (await as(ana, "select public.crm_application_submit($1,100) r", [a.id]))[0].r; expect(sub.reference_number ?? a.reference_number).toBe(a.reference_number);
    await as(ana, "select public.crm_application_submit($1,100)", [a.id]);
    expect(await stage(l)).toBe("APPLICATION_SUBMITTED");
    expect(await n("select count(*)::int n from public.application_history where application_id=$1 and event='SUBMITTED'", [a.id])).toBe(1);
    await fail(as(ana, "select public.crm_application_save($1,'{}'::jsonb,50,null)", [a.id]), /draft/i);
    await fail(adm("update public.applications set submitted_data='{}' where id=$1", [a.id]), /./);
    expect((await adm("select reference_number r from public.applications where id=$1", [a.id]))[0].r).toBe(a.reference_number);
  });
  it("another counsellor cannot read, save or submit", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    expect(await as(ben, "select id from public.applications where id=$1", [a.id])).toHaveLength(0);
    await fail(as(ben, "select public.crm_application_save($1,'{}'::jsonb,1,null)", [a.id]), /access denied/i);
    await fail(as(ben, "select public.crm_application_submit($1,100)", [a.id]), /access denied/i);
  });
});

describe("offline flow, documents and review", () => {
  it("received completed form moves the lead to submitted; replacement keeps history; one current per kind", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l, "OFFLINE"); expect(a.status).toBe("AWAITING_FORM");
    const reg = (p: string) => as(ana, "select public.crm_application_register_document($1,'COMPLETED_FORM',$2,'form.pdf','application/pdf',1000) r", [a.id, p]);
    await reg(`${a.id}/COMPLETED_FORM/a.pdf`); expect(await stage(l)).toBe("APPLICATION_SUBMITTED");
    expect((await adm("select app_status s from public.applications where id=$1", [a.id]))[0].s).toBe("FORM_RECEIVED");
    await reg(`${a.id}/COMPLETED_FORM/b.pdf`);
    expect(await n("select count(*)::int n from public.application_documents where application_id=$1 and kind='COMPLETED_FORM'", [a.id])).toBe(2);
    expect(await n("select count(*)::int n from public.application_documents where application_id=$1 and kind='COMPLETED_FORM' and is_current", [a.id])).toBe(1);
    await fail(as(ana, "select public.crm_application_register_document($1,'PHOTO','x/../y','p.exe','application/x-msdownload',10)", [a.id]), /./);
    await fail(as(ana, "select public.crm_application_register_document($1,'PHOTO','x','p.pdf','application/pdf',99999999)", [a.id]), /./);
  });
  it("counsellors cannot verify documents, approve or reject; admin approves only after verification and approval never confirms admission", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l, "ONLINE", FULL); await as(ana, "select public.crm_application_submit($1,100)", [a.id]);
    const d = (await as(ana, "select public.crm_application_register_document($1,'CLASS10',$2,'c.pdf','application/pdf',500) r", [a.id, `${a.id}/CLASS10/x.pdf`]))[0].r;
    await fail(as(ana, "select public.crm_application_review($1,'APPROVE','{}'::jsonb)", [a.id]), /./);
    await fail(as(ana, "select public.crm_application_document_review($1,'VERIFIED',null)", [d.id]), /./);
    await fail(as(admin, "select public.crm_application_review($1,'APPROVE','{}'::jsonb)", [a.id]), /Verify the documents/);
    await as(admin, "select public.crm_application_document_review($1,'VERIFIED',null)", [d.id]);
    await as(admin, "select public.crm_application_review($1,'APPROVE',$2::jsonb)", [a.id, JSON.stringify({ eligibility_status: "VERIFIED" })]);
    const r = (await adm("select a.app_status s, l.stage from public.applications a join public.leads l on l.id=a.lead_id where a.id=$1", [a.id]))[0];
    expect(r.s).toBe("APPROVED"); expect(r.stage).toBe("APPLICATION_SUBMITTED"); expect(await n("select count(*)::int n from public.admissions where lead_id=$1", [l])).toBe(0);
  });
});

describe("stats, scope and deletion", () => {
  it("production stats exclude test applications; counsellors see only their own", async () => {
    const t = await mk({ to: ana, test: true }); await create(ana, t);
    const p = (await as(admin, "select public.crm_application_stats('PRODUCTION') r"))[0].r, tt = (await as(admin, "select public.crm_application_stats('TEST') r"))[0].r;
    expect(Number(tt.drafts)).toBeGreaterThanOrEqual(1);
    const mine = (await as(ben, "select public.crm_application_stats('ALL') r"))[0].r; expect(Number(mine.drafts ?? 0)).toBeLessThanOrEqual(Number(p.drafts) + Number(tt.drafts));
  });
  it("a production lead with a draft is delete-protected; a test lead with one can be deleted with its application history", async () => {
    const prod = await mk({ to: ana }); await create(ana, prod);
    const pv = (await as(admin, "select public.crm_lead_delete_preview($1::uuid[],'PRODUCTION') r", [[prod]]))[0].r; expect(JSON.stringify(pv)).toMatch(/protected|application/i);
    const t = await mk({ to: ana, test: true }); const a = await create(ana, t);
    const out = (await as(admin, "select public.crm_lead_delete_execute($1::uuid[],'TEST','DELETE LEAD',false,null) r", [[t]]))[0].r; expect(JSON.stringify(out)).toMatch(/deleted/i);
    expect(await n("select count(*)::int n from public.applications where id=$1", [a.id])).toBe(0);
  });
});

describe("0020 — new student registered together with the application", () => {
  const start = (u: string, method: string, student: object, data: object = {}, assign: string | null = null, auto = false) =>
    as(u, "select public.crm_application_start_new($1,$2::jsonb,$3::jsonb,$4,$5) r", [method, JSON.stringify(student), JSON.stringify(data), assign, auto]).then((r) => r[0].r);
  const leadCount = () => n("select count(*)::int n from public.leads");
  it("compat is ok and runnable by a database administrator without an app login (SQL Editor), but not by anon-like app users", async () => {
    const r = (await adm("select public.crm_schema_compat() r"))[0].r; expect(r).toMatchObject({ ok: true, missing: [] }); expect(r.latest_migration).toMatch(/^0020/);
    await fail(as(ana, "select public.crm_schema_compat()"), /Administrator permission required/);
  });
  it("works on an EMPTY CRM: one transaction creates the student and an online draft; nothing exists before", async () => {
    await adm("truncate public.leads cascade"); expect(await leadCount()).toBe(0);
    const r = await start(admin, "ONLINE", { full_name: "Priya Nair", mobile: "9876500001", programme: "B.Tech" }, { programme_applied: "B.Tech" });
    expect(r).toMatchObject({ created: true, duplicate: false }); expect(r.application.status).toBe("DRAFT"); expect(r.application.reference_number).toMatch(/^SRU-APP-2027-\d{6}$/);
    expect(await leadCount()).toBe(1); expect(await stage(r.lead_id)).toBe("APPLICATION_STARTED");
    const l = (await adm("select acquisition_source::text s, is_synthetic, mobile from public.leads where id=$1", [r.lead_id]))[0]; expect(l).toMatchObject({ s: "MANUAL", is_synthetic: false, mobile: "+919876500001" });
    expect((await adm("select form_data from public.applications where id=$1", [r.application.id]))[0].form_data).toMatchObject({ full_name: "Priya Nair", mobile: "9876500001" });
  });
  it("a counsellor who registers a student owns it, with assignment audit; another counsellor cannot see it", async () => {
    const r = await start(ana, "ONLINE", { full_name: "Ravi Kumar", mobile: "9876500002" });
    expect((await adm("select assigned_to from public.leads where id=$1", [r.lead_id]))[0].assigned_to).toBe(ana);
    expect(await n("select count(*)::int n from public.lead_assignments where lead_id=$1 and assigned_to=$2 and assigned_by=$2", [r.lead_id, ana])).toBe(1);
    expect(await as(ben, "select id from public.leads where id=$1", [r.lead_id])).toHaveLength(0);
    await fail(start(ana, "ONLINE", { full_name: "X Y", mobile: "9876500009" }, {}, ben), /Only an administrator/); await fail(start(ana, "ONLINE", { full_name: "X Y", mobile: "9876500009" }, {}, null, true), /Only an administrator/);
  });
  it("duplicate protection: the same student is offered, never duplicated; others' students are not revealed; a shared mobile with a different name is kept separate", async () => {
    const before = await leadCount();
    const d = await start(admin, "ONLINE", { full_name: "Ravi Kumar", mobile: "98765 00002" }); expect(d).toMatchObject({ created: false, duplicate: true }); expect(d.matches).toHaveLength(1); expect(d.matches[0].application_id).toBeTruthy();
    expect(await leadCount()).toBe(before);
    const h = await start(ben, "ONLINE", { full_name: "Ravi Kumar", mobile: "9876500002" }); expect(h).toMatchObject({ duplicate: true, hidden: true, matches: [] }); expect(JSON.stringify(h)).not.toMatch(/Ravi/);
    expect(await leadCount()).toBe(before);
    const sib = await start(admin, "ONLINE", { full_name: "Meena Kumar", mobile: "9876500002" }); expect(sib.created).toBe(true); expect(await leadCount()).toBe(before + 1);
    expect((await adm("select needs_review from public.leads where id=$1", [sib.lead_id]))[0].needs_review).toBe(true);
  });
  it("concurrent identical requests create one student and one application", async () => {
    const res = await Promise.all([start(ana, "OFFLINE", { full_name: "Kiran Rao", mobile: "9876500003" }), start(ana, "OFFLINE", { full_name: "Kiran Rao", mobile: "9876500003" }), start(ana, "OFFLINE", { full_name: "Kiran Rao", mobile: "9876500003" })].map((p) => p.catch((e) => ({ error: String(e) }))));
    expect(await n("select count(*)::int n from public.leads where mobile='+919876500003'")).toBe(1); expect(await n("select count(*)::int n from public.applications a join public.leads l on l.id=a.lead_id where l.mobile='+919876500003'")).toBe(1);
    expect(res.filter((r: any) => r.created).length).toBe(1);
  });
  it("offline registration does not start the lead stage; test students stay in the test scope; invalid input creates nothing", async () => {
    const o = await start(admin, "OFFLINE", { full_name: "Offline Student", mobile: "9876500004" }, {}, ana); expect(o.application.status).toBe("AWAITING_FORM"); expect(await stage(o.lead_id)).not.toBe("APPLICATION_STARTED");
    expect((await adm("select assigned_to from public.leads where id=$1", [o.lead_id]))[0].assigned_to).toBe(ana);
    const t = await start(admin, "ONLINE", { full_name: "Test Applicant", mobile: "9876500005", is_synthetic: true }); expect((await adm("select is_synthetic from public.leads where id=$1", [t.lead_id]))[0].is_synthetic).toBe(true);
    const asCounsellor = await start(ana, "ONLINE", { full_name: "Not Test", mobile: "9876500006", is_synthetic: true }); expect((await adm("select is_synthetic from public.leads where id=$1", [asCounsellor.lead_id]))[0].is_synthetic).toBe(false);
    const before = await leadCount();
    await fail(start(admin, "ONLINE", { full_name: "Bad Mobile", mobile: "12345" }), /valid 10-digit/); await fail(start(admin, "ONLINE", { full_name: "A", mobile: "9876500007" }), /full name/); await fail(start(admin, "PAPER", { full_name: "Pa Per", mobile: "9876500007" }), /online or offline/);
    // production and test data are isolated: a test student reusing a production mobile becomes its own test record and is never matched to (or flagged against) the production student
    const iso = await start(admin, "ONLINE", { full_name: "Priya Nair", mobile: "9876500001", is_synthetic: true }); expect(iso.created).toBe(true);
    expect(await leadCount()).toBe(before + 1);
    expect(await n("select count(*)::int n from public.duplicate_candidates where lead_id=$1 or matched_lead_id=$1", [iso.lead_id])).toBe(0);
  });
  it("registering a student and submitting moves the lead to submitted; approval still does not confirm admission", async () => {
    const r = await start(ana, "ONLINE", { full_name: "Full Flow", mobile: "9876500008" }, { ...FULL, full_name: "Full Flow", mobile: "9876500008" });
    await as(ana, "select public.crm_application_submit($1,100)", [r.application.id]); expect(await stage(r.lead_id)).toBe("APPLICATION_SUBMITTED");
    expect(await n("select count(*)::int n from public.admissions where lead_id=$1", [r.lead_id])).toBe(0);
  });
  it("submitting completes EMPTY lead fields from the application (email, state, district, programme, alternate mobile) and never overwrites existing ones", async () => {
    const r = await start(admin, "ONLINE", { full_name: "Blank Lead", mobile: "9876500020" }, { ...FULL, full_name: "Blank Lead", mobile: "9876500020", email: "Blank@Example.com", state: "Chhattisgarh", district: "Raipur", alternate_mobile: "9123456780", programme_applied: "MBA" });
    await as(admin, "select public.crm_application_submit($1,100)", [r.application.id]);
    expect((await adm("select email, state, district, programme, alternate_mobile from public.leads where id=$1", [r.lead_id]))[0]).toMatchObject({ email: "blank@example.com", state: "Chhattisgarh", district: "Raipur", programme: "MBA", alternate_mobile: "+919123456780" });
    const ex = await mk({ to: ana }); const a = await create(ana, ex, "ONLINE", { ...FULL, email: "other@x.in", state: "Odisha", programme_applied: "M.Tech" });
    await as(ana, "select public.crm_application_submit($1,100)", [a.id]);
    expect((await adm("select programme from public.leads where id=$1", [ex]))[0].programme).toBe("B.Tech");        // the lead's own value is kept
  });
});
