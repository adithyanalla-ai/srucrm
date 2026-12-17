import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createUser, startDb, type TestDb } from "./harness";

/** 0024 — CRM-only website delivery: Formspree mirror functions retired (history kept), replay counting, monitoring overview, controlled retry. */
let db: TestDb; let admin: string, cA: string;
const adm = async (sql: string, params: unknown[] = []) => (await db.admin.query(sql, params)).rows;
const asU = (u: string, sql: string, params: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, params)).rows);
const svc = (sql: string, params: unknown[] = []) => db.service(async (c) => (await c.query(sql, params)).rows);
const ev = (id: string, o: Record<string, unknown> = {}) => db.admin.query(
  "insert into public.webhook_events (provider, external_event_id, event_type, payload, status, attempts, next_retry_at, error, received_at) values ('WEBSITE',$1,'admission_enquiry',$2::jsonb,$3,$4,$5,$6,$7)",
  [id, JSON.stringify({ student_name: "Secret Student", mobile_number: "+919800000000" }), o.status ?? "FAILED", o.attempts ?? 0, o.next ?? null, o.error ?? null, o.received ?? new Date().toISOString()]);

beforeAll(async () => { db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN"); cA = await createUser(db, "Counsellor A", "COUNSELLOR"); }, 180_000);
afterAll(async () => { await db?.stop(); });

describe("Formspree retirement keeps history", () => {
  it("mirror functions are gone, the historical table and its rows remain readable by administrators only", async () => {
    for (const f of ["crm_claim_mirror_retries(integer)", "crm_record_delivery(jsonb)", "crm_delivery_overview(integer)"]) expect((await adm("select to_regprocedure($1) p", [`public.${f}`]))[0].p).toBeNull();
    await db.admin.query("insert into public.lead_delivery_status (submission_id, channel, status) values ('hist-0001-aaaa','FORMSPREE','DELIVERED')");
    await applyMigration(db, "0024");                                                   // re-runnable, drops nothing of the history
    expect(await adm("select 1 from public.lead_delivery_status where submission_id='hist-0001-aaaa'")).toHaveLength(1);
    expect(await asU(admin, "select 1 from public.lead_delivery_status")).toHaveLength(1);
    expect(await asU(cA, "select 1 from public.lead_delivery_status")).toHaveLength(0);
  });
});

describe("replay counting and recovery bookkeeping", () => {
  it("a replayed event id is counted (service role only) and never creates a second event", async () => {
    await ev("SRU27-REPLAY01", { status: "PROCESSED" });
    await svc("select public.crm_webhook_note_replay('WEBSITE','SRU27-REPLAY01')"); await svc("select public.crm_webhook_note_replay('WEBSITE','SRU27-REPLAY01')");
    expect((await adm("select replays, last_replay_at is not null as at from public.webhook_events where external_event_id='SRU27-REPLAY01'"))[0]).toEqual({ replays: 2, at: true });
    await expect(asU(cA, "select public.crm_webhook_note_replay('WEBSITE','x')")).rejects.toThrow(/permission denied/i);
    await expect(db.anon(async (c) => (await c.query("select public.crm_webhook_mark_recovered(gen_random_uuid())")).rows)).rejects.toThrow(/permission denied/i);
  });
});

describe("monitoring overview (administrators only, no personal data)", () => {
  it("reports last received, processed, pending recovery, failed, last recovery and duplicates prevented", async () => {
    await ev("SRU27-FAILED001", { status: "FAILED", attempts: 48, next: null, error: "permission denied for table x; +919800000000 Secret Student" });
    await ev("SRU27-WAITING01", { status: "FAILED", attempts: 2, next: new Date(Date.now() + 600_000).toISOString(), error: "Could not find the function public.foo in the schema cache" });
    await ev("SRU27-STUCK0001", { status: "RECEIVED", received: new Date(Date.now() - 3_600_000).toISOString() });
    const id = (await adm("select id from public.webhook_events where external_event_id='SRU27-REPLAY01'"))[0].id;
    await svc("select public.crm_webhook_mark_recovered($1)", [id]);
    const o = (await asU(admin, "select public.crm_website_integration_overview(30) r"))[0].r;
    expect(o).toMatchObject({ processed: 1, pending_recovery: 2, failed: 1, recovered: 1, replays_ignored: 2 });
    expect(o.last_received_at).toBeTruthy(); expect(o.last_recovery_at).toBeTruthy();
    const classes = Object.fromEntries(o.problems.map((p: any) => [p.submission_id, p.error_class]));
    expect(classes).toMatchObject({ "SRU27-FAILED001": "permission", "SRU27-WAITING01": "schema_missing" });
    const text = JSON.stringify(o); for (const leak of ["Secret Student", "+919800000000", "permission denied for table"]) expect(text).not.toContain(leak);
  });
  it("counsellors and anon cannot read the overview or retry", async () => {
    await expect(asU(cA, "select public.crm_website_integration_overview(30)")).rejects.toThrow(/administrator|permission|not authorised/i);
    await expect(asU(cA, "select public.crm_website_requeue(null)")).rejects.toThrow(/administrator|permission|not authorised/i);
    await expect(db.anon(async (c) => (await c.query("select public.crm_website_integration_overview(30)")).rows)).rejects.toThrow(/permission denied/i);
  });
});

describe("administrator-controlled retry", () => {
  it("requeues exhausted and stuck events (audited), the retry job can claim them, and a selected id only touches that event", async () => {
    const one = (await adm("select id from public.webhook_events where external_event_id='SRU27-FAILED001'"))[0].id;
    expect((await asU(admin, "select public.crm_website_requeue($1::uuid[]) n", [[one]]))[0].n).toBe(1);
    expect((await adm("select status, attempts, next_retry_at <= now() as due from public.webhook_events where id=$1", [one]))[0]).toEqual({ status: "FAILED", attempts: 0, due: true });
    expect((await adm("select next_retry_at > now() as later from public.webhook_events where external_event_id='SRU27-WAITING01'"))[0].later).toBe(true);   // untouched
    expect((await asU(admin, "select public.crm_website_requeue(null) n"))[0].n).toBeGreaterThanOrEqual(2);
    const claimed = await svc("select * from public.crm_claim_failed_webhooks(50, 600)");
    expect(claimed.map((c: any) => c.id)).toContain(one);
    expect((await adm("select count(*)::int n from public.audit_logs where action='WEBSITE_EVENTS_REQUEUED'"))[0].n).toBe(2);
    expect((await asU(admin, "select (public.crm_website_integration_overview(30)->>'failed')::int n"))[0].n).toBe(0);
  });
});
