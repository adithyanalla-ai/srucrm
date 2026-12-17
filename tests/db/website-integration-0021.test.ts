import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

/** 0021 — website source detail is applied inside crm_ingest_lead, in the same transaction, for the service role only. */
let db: TestDb;
const svc = (sql: string, params: unknown[] = []) => db.service(async (c) => (await c.query(sql, params)).rows);
const adm = async (sql: string, params: unknown[] = []) => (await db.admin.query(sql, params)).rows;
const web = (id: string, o: Record<string, unknown> = {}) => ({ channel: "WEBSITE", acquisition_source: "WEBSITE", external_id: id, enquiry_type: "admission_enquiry", full_name: "Asha Verma", mobile: "+919811100001", email: "asha@example.test", admission_year: 2027, consent: true, ...o });
const ingest = async (p: object) => (await svc("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify(p)]))[0].r;

beforeAll(async () => { db = await startDb(); await createUser(db, "Admin One", "ADMIN"); }, 180_000);
afterAll(async () => { await db?.stop(); });

describe("0021 website lead integration", () => {
  it("verify_0021.sql runs with no app login and every check is ok", async () => {
    const v = (await import("node:fs")).readFileSync(new URL("../../docs/sql/verify_0021.sql", import.meta.url), "utf8");
    const parts = v.split(/;\s*\n/).filter((x) => /select/i.test(x)); expect(parts.length).toBe(5);
    for (const q of parts) expect((await adm(q.replace(/^--.*$/gm, "")))[0].ok, q.slice(0, 80)).toBe(true);
  });
  it("a new website lead and its enquiry carry source_detail; a replay changes nothing", async () => {
    const a = await ingest(web("w-1")); expect(a.is_new).toBe(true);
    expect((await adm("select source_detail from public.leads where id=$1", [a.lead_id]))[0].source_detail).toBe("SRU Admissions Website");
    expect((await adm("select source_detail from public.lead_enquiries where id=$1", [a.enquiry_id]))[0].source_detail).toBe("SRU Admissions Website");
    const again = await ingest(web("w-1")); expect(again.duplicate_event).toBe(true); expect(await adm("select 1 from public.lead_enquiries where lead_id=$1", [a.lead_id])).toHaveLength(1);
  });
  it("a repeat enquiry is tagged on the enquiry only and never overwrites the student's original detail", async () => {
    await adm("update public.leads set source_detail='Imported: Fair 2026' where mobile='+919811100001'");
    const b = await ingest(web("w-2")); expect(b.matched).toBe(true);
    expect((await adm("select source_detail from public.leads where id=$1", [b.lead_id]))[0].source_detail).toBe("Imported: Fair 2026");
    expect((await adm("select source_detail from public.lead_enquiries where id=$1", [b.enquiry_id]))[0].source_detail).toBe("SRU Admissions Website");
    expect(await adm("select 1 from public.leads where mobile='+919811100001'")).toHaveLength(1);
  });
  it("non-website channels are not tagged, and a different student sharing a mobile stays a separate lead", async () => {
    const m = await ingest(web("meta-1", { channel: "META", acquisition_source: "META", full_name: "Rohit Singh", mobile: "+919811100002", email: "" })); expect((await adm("select source_detail from public.leads where id=$1", [m.lead_id]))[0].source_detail).toBeNull();
    const f = await ingest(web("w-3", { full_name: "Neha Different", mobile: "+919811100001", email: "" })); expect(f.lead_id).not.toBe((await adm("select id from public.leads where full_name='Asha Verma'"))[0].id);
  });
  it("browsers cannot call it; the service role (and only it) can", async () => {
    await expect(db.admin.query("set role anon; select public.crm_ingest_lead('{}'::jsonb)")).rejects.toThrow(/permission denied/i);
    await db.admin.query("reset role");
  });
});
