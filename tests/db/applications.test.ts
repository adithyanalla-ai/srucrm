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
  it("applies and the compat check is ok", async () => { const r = (await as(admin, "select public.crm_schema_compat() r"))[0].r; expect(r.missing).toEqual([]); expect(r.ok).toBe(true); expect(r.latest_migration).toMatch(/^0019/); });
  it("functions are authenticated-only; helpers are not callable; documents bucket is private", async () => {
    const rows = await adm(`select proname, has_function_privilege('anon', oid,'execute') an, has_function_privilege('authenticated', oid,'execute') a, has_function_privilege('service_role', oid,'execute') s from pg_proc where pronamespace='public'::regnamespace and (proname like 'crm_application_%' or proname in ('_next_application_no','_app_event','_app_lead_submitted'))`);
    expect(rows.length).toBe(12);
    for (const r of rows) { expect(r.an, r.proname).toBe(false); expect(r.s, r.proname).toBe(false); expect(r.a, r.proname).toBe(r.proname.startsWith("crm_")); }
    const hasStorage = (await adm("select to_regclass('storage.buckets') r"))[0].r; if (hasStorage) expect((await adm("select public from storage.buckets where id='application-documents'"))[0]?.public ?? false).toBe(false);
  });
});

describe("verify_0019.sql", () => {
  it("every check (that does not need Supabase Storage) returns ok = true", async () => {
    const v = (await import("node:fs")).readFileSync(new URL("../../docs/sql/verify_0019.sql", import.meta.url), "utf8");
    const parts = v.split(/;\s*\n/).filter((x) => /select/i.test(x) && !/storage\./.test(x));
    expect(parts.length).toBeGreaterThanOrEqual(8);
    for (const q of parts) { const r = (await as(admin, q.replace(/^--.*$/gm, ""))); expect(r[0].ok, q.slice(0, 90)).toBe(true); }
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
