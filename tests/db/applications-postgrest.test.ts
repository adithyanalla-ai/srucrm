import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";
import { hasPostgrest, jwt, startPostgrest, type Rest } from "./postgrest";

/** PostgREST contract for the application workflow: named arguments, grants, RLS and the JSON the app code relies on — exactly as Supabase resolves them. */
let db: TestDb, rest: Rest, admin: string, ana: string, ben: string, ta: string, tb: string, tadmin: string;
const adm = (q: string, p: unknown[] = []) => db.admin.query(q, p).then((r) => r.rows);
beforeAll(async () => {
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN"); ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 50 });
  if (hasPostgrest) { rest = await startPostgrest(db); ta = jwt({ sub: ana, role: "authenticated" }); tb = jwt({ sub: ben, role: "authenticated" }); tadmin = jwt({ sub: admin, role: "authenticated" }); }
}, 180_000);
afterAll(async () => { await rest?.stop(); await db?.stop(); });

describe.skipIf(!hasPostgrest)("application workflow over PostgREST", () => {
  const start = (tok: string, student: object, method = "ONLINE", extra: object = {}) => rest.rpc("crm_application_start_new", { p_method: method, p_student: student, p_data: {}, ...extra }, tok);
  it("anonymous callers are refused for every application function", async () => {
    for (const [fn, args] of [["crm_application_start_new", { p_method: "ONLINE", p_student: {} }], ["crm_application_create", { p_lead: "00000000-0000-0000-0000-000000000000", p_method: "ONLINE" }], ["crm_application_stats", { p_scope: "ALL" }]] as const) {
      const r = await rest.rpc(fn, args as object); expect([401, 403], fn).toContain(r.status);
    }
  });
  it("new student on an empty CRM: 200 with the shape the browser expects", async () => {
    const r = await start(tadmin, { full_name: "Contract One", mobile: "9822200001", programme: "B.Tech" }, "ONLINE", { p_auto: false });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ created: true, duplicate: false, application: { status: "DRAFT", method: "ONLINE" } }); expect(r.body.application.reference_number).toMatch(/^SRU-APP-2027-\d{6}$/);
  });
  it("counsellor creates and owns; the same student again returns the match; another counsellor learns nothing", async () => {
    const a = await start(ta, { full_name: "Contract Two", mobile: "9822200002" }); expect(a.body.created).toBe(true);
    const again = await start(ta, { full_name: "Contract Two", mobile: "9822200002" }); expect(again.body).toMatchObject({ created: false, duplicate: true }); expect(again.body.matches[0].application_id).toBe(a.body.application.id);
    const other = await start(tb, { full_name: "Contract Two", mobile: "9822200002" }); expect(other.body).toMatchObject({ duplicate: true, hidden: true, matches: [] });
    expect((await adm("select count(*)::int n from public.leads where mobile='+919822200002'"))[0].n).toBe(1);
  });
  it("only administrators may choose the counsellor; invalid input is a clean 4xx with a readable message", async () => {
    const r = await start(ta, { full_name: "Contract Three", mobile: "9822200003" }, "ONLINE", { p_assign_to: ben }); expect(r.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(r.body)).toMatch(/administrator/i);
    const bad = await start(tadmin, { full_name: "X", mobile: "123" }); expect(bad.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(bad.body)).toMatch(/full name|mobile/i);
    expect((await adm("select count(*)::int n from public.leads where full_name like 'Contract Three%'"))[0].n).toBe(0);
  });
  it("the browser's own reads work: lead picker embed, application detail embed, list, stats and the counsellor's isolation", async () => {
    const lid = (await adm("select id from public.leads where mobile='+919822200002'"))[0].id;
    const pick = await rest.get(`/leads?select=id,lead_code,full_name,mobile,stage,is_synthetic,applications(id,reference_number,app_status)&deleted_at=is.null&or=(full_name.ilike.*Contract*,mobile.ilike.*9822200002*)`, ta);
    expect(pick.status).toBe(200); expect(pick.body.map((x: { full_name: string }) => x.full_name)).toEqual(["Contract Two"]); expect(pick.body[0].applications.reference_number).toMatch(/^SRU-APP/);
    const det = await rest.get(`/applications?select=id,form_data,data_version,leads!inner(id,full_name,assigned_to,is_synthetic)&lead_id=eq.${lid}`, ta); expect(det.status).toBe(200); expect(det.body[0].form_data).toMatchObject({ full_name: "Contract Two", mobile: "9822200002" });
    expect((await rest.get(`/applications?select=id,leads!inner(id)&lead_id=eq.${lid}`, tb)).body).toEqual([]);
    const st = await rest.rpc("crm_application_stats", { p_scope: "PRODUCTION" }, tadmin); expect(st.status).toBe(200); expect(st.body.drafts).toBeGreaterThanOrEqual(2);
    const mine = await rest.rpc("crm_application_stats", { p_scope: "PRODUCTION" }, tb); expect(mine.body.drafts).toBe(0);
  });
  it("save and submit by named arguments, with the version contract; submit moves the lead and never confirms an admission", async () => {
    const r = await start(ta, { full_name: "Contract Four", mobile: "9822200004" }, "ONLINE");
    const id = r.body.application.id as string;
    const s1 = await rest.rpc("crm_application_save", { p_app: id, p_data: { programme_applied: "B.Tech", declaration_confirmed: true }, p_completion: 30, p_expected_version: null }, ta); expect(s1.status).toBe(200); expect(s1.body.data_version).toBe(2);
    const stale = await rest.rpc("crm_application_save", { p_app: id, p_data: { gender: "MALE" }, p_completion: 31, p_expected_version: 1 }, ta); expect(stale.status).toBe(400);   // answers immediately (a 40001 would be retried by PostgREST forever)
    expect(JSON.stringify(stale.body)).toMatch(/version_conflict/);
    const sub = await rest.rpc("crm_application_submit", { p_app: id, p_completion: 100 }, ta); expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    const row = (await adm("select l.stage, (select count(*) from public.admissions where lead_id=l.id)::int adm from public.leads l join public.applications a on a.lead_id=l.id where a.id=$1", [id]))[0]; expect(row).toMatchObject({ stage: "APPLICATION_SUBMITTED", adm: 0 });
    expect((await rest.rpc("crm_application_review", { p_app: id, p_action: "APPROVE", p_fields: {} }, ta)).status).toBeGreaterThanOrEqual(400);
  });
});
