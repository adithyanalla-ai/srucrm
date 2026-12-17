import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

/** 0022 — website outbox: the anon role can only ENQUEUE into the existing event log, guarded by a Vault secret. */
let db: TestDb;
const SECRET = "outbox-secret-0123456789abcdef-test";
const adm = async (sql: string, params: unknown[] = []) => (await db.admin.query(sql, params)).rows;
const anon = (sql: string, params: unknown[] = []) => db.anon(async (c) => (await c.query(sql, params)).rows);
const payload = (id: string, o: Record<string, unknown> = {}) => ({ source: "website", submission_id: id, enquiry_type: "admission_enquiry", student_name: "Outbox Student", mobile_number: "+919822200001", email: "o@example.test",
  interested_program: "B.Tech", admission_year: "2027", consent: true, consent_text: "I agree to be contacted about admissions.", consent_text_version: "2026-12-v2", utm_campaign: "spring", submission_timestamp: new Date().toISOString(), ...o });
const enqueue = (secret: string | null, id: string, type: string, p: unknown) => anon("select public.crm_website_outbox_enqueue($1,$2,$3,$4::jsonb) r", [secret, id, type, JSON.stringify(p)]).then((r) => r[0].r as string);

beforeAll(async () => {
  db = await startDb(); await createUser(db, "Admin One", "ADMIN");
  await db.admin.query("create schema if not exists vault; create table vault.secrets_store (name text, decrypted_secret text, created_at timestamptz default now(), updated_at timestamptz default now()); create view vault.decrypted_secrets as select * from vault.secrets_store");
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("0022 website outbox", () => {
  it("refuses everything while the Vault secret is not configured", async () => {
    await expect(enqueue(SECRET, "ob-unconfigured-1", "admission_enquiry", payload("ob-unconfigured-1"))).rejects.toThrow(/not configured/i);
    await db.admin.query("insert into vault.secrets_store(name, decrypted_secret) values ('website_outbox_secret', $1)", [SECRET]);
  });
  it("rejects a wrong or missing secret and writes nothing", async () => {
    await expect(enqueue("wrong-secret-wrong-secret-xx", "ob-auth-00001", "admission_enquiry", payload("ob-auth-00001"))).rejects.toThrow(/not authorised|permission/i);
    await expect(enqueue(null, "ob-auth-00001", "admission_enquiry", payload("ob-auth-00001"))).rejects.toThrow();
    expect(await adm("select 1 from public.webhook_events where external_event_id='ob-auth-00001'")).toHaveLength(0);
  });
  it("validates the event id, type, payload shape, id match and size", async () => {
    for (const [id, t, p] of [["short", "admission_enquiry", payload("short")], ["ob-mismatch-1", "admission_enquiry", payload("different-id-1")], ["ob-badtype-01", "hack", payload("ob-badtype-01")], ["ob-bigbody-01", "admission_enquiry", payload("ob-bigbody-01", { student_name: "x".repeat(31000) })]] as const) {
      await expect(enqueue(SECRET, id, t, p), id).rejects.toThrow(/invalid|mismatch/i);
    }
    expect(await adm("select 1 from public.webhook_events where external_event_id like 'ob-%'")).toHaveLength(0);
  });
  it("queues a FAILED, due-now WEBSITE event with the complete payload (consent text and version preserved); a replay is a no-op", async () => {
    expect(await enqueue(SECRET, "ob-queue-00001", "admission_enquiry", payload("ob-queue-00001"))).toBe("queued");
    expect(await enqueue(SECRET, "ob-queue-00001", "admission_enquiry", payload("ob-queue-00001"))).toBe("exists");
    const r = await adm("select provider, status, attempts, next_retry_at <= now() as due, payload from public.webhook_events where external_event_id='ob-queue-00001'");
    expect(r).toHaveLength(1); expect(r[0]).toMatchObject({ provider: "WEBSITE", status: "FAILED", attempts: 0, due: true });
    expect(r[0].payload).toMatchObject({ consent: true, consent_text: "I agree to be contacted about admissions.", consent_text_version: "2026-12-v2", utm_campaign: "spring" });
  });
  it("the existing atomic claim returns it for the retry job exactly once per lease", async () => {
    const a = await adm("select * from public.crm_claim_failed_webhooks(10, 600)"); expect(a.map((x) => x.id)).toHaveLength(1);
    expect(await adm("select * from public.crm_claim_failed_webhooks(10, 600)")).toHaveLength(0);
  });
  it("anon can do nothing else: no table access, and authenticated/service_role cannot call it", async () => {
    await expect(anon("select * from public.webhook_events")).rejects.toThrow(/permission denied/i);
    await expect(anon("select * from public.leads")).rejects.toThrow(/permission denied/i);
    expect((await adm("select has_function_privilege('authenticated','public.crm_website_outbox_enqueue(text,text,text,jsonb)','execute') a, has_function_privilege('service_role','public.crm_website_outbox_enqueue(text,text,text,jsonb)','execute') s"))[0]).toEqual({ a: false, s: false });
  });
  it("verify_0022.sql: every check is ok", async () => {
    const v = (await import("node:fs")).readFileSync(new URL("../../docs/sql/verify_0022.sql", import.meta.url), "utf8");
    const parts = v.split(/;\s*\n/).filter((x) => /select/i.test(x)); expect(parts.length).toBe(4);
    for (const q of parts) expect((await adm(q.replace(/^--.*$/gm, "")))[0].ok, q.slice(0, 80)).toBe(true);
  });
});
