import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createUser, startDb, type TestDb } from "./harness";

vi.mock("@/lib/supabase/admin", () => ({
  hasServiceRole: () => true,
  supabaseAdmin: () => ({ rpc: async () => ({ data: [], error: null }), from: () => ({ insert: () => ({ select: () => ({ single: async () => ({ data: { id: 1 } }) }) }), update: () => ({ eq: async () => ({}) }) }) }),
}));

// pg_cron / pg_net / Vault do not exist in plain PostgreSQL: minimal stand-ins with the same names and signatures Supabase exposes.
const STUBS = `
create schema if not exists vault; create schema if not exists net;
create table vault.secrets_store (name text, decrypted_secret text, created_at timestamptz default now(), updated_at timestamptz default now());
create view vault.decrypted_secrets as select * from vault.secrets_store;
create table net._captured (id bigserial primary key, url text, headers jsonb, body jsonb, method text default 'POST');
create table net._http_response (id bigint primary key, status_code int, content text, error_msg text, created timestamptz default now());
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{"Content-Type":"application/json"}', timeout_milliseconds int default 5000)
  returns bigint language sql as $$ insert into net._captured(url, headers, body) values (url, headers, body) returning id $$;
`;
let db: TestDb;
const setSecrets = async (url: string | null, secret: string | null) => {
  await db.admin.query("delete from vault.secrets_store");
  if (url !== null) await db.admin.query("insert into vault.secrets_store(name, decrypted_secret) values ('crm_app_url', $1)", [url]);
  if (secret !== null) await db.admin.query("insert into vault.secrets_store(name, decrypted_secret) values ('crm_cron_secret', $1)", [secret]);
  await db.admin.query("delete from net._captured; delete from public.cron_job_runs");
};
const call = async () => (await db.admin.query("select public.crm_cron_call('webhook-retries', '/api/cron/webhook-retries') r")).rows[0].r as number | null;
const captured = async () => (await db.admin.query("select * from net._captured order by id")).rows;
const lastRun = async () => (await db.admin.query("select * from public.cron_job_runs order by id desc limit 1")).rows[0];

beforeAll(async () => { db = await startDb(); await db.admin.query(STUBS); }, 180_000);
afterAll(async () => { await db?.stop(); });
beforeEach(() => { process.env.CRON_SECRET = "placeholder"; });

describe("crm_cron_call → /api/cron/webhook-retries compatibility", () => {
  it("builds a POST to <origin>/api/cron/webhook-retries with exactly `Authorization: Bearer <secret>` that the route accepts (HTTP 200)", async () => {
    const secret = "k".repeat(48);
    await setSecrets("https://srucrm-test.vercel.app", secret);
    process.env.CRON_SECRET = secret;
    expect(await call()).toBeTruthy();
    const [c] = await captured();
    expect(c.url).toBe("https://srucrm-test.vercel.app/api/cron/webhook-retries");
    expect(c.headers.Authorization).toBe(`Bearer ${secret}`);
    const { POST } = await import("@/app/api/cron/webhook-retries/route");
    const res = await POST(new NextRequest(c.url, { method: "POST", headers: c.headers }));
    expect(res.status).toBe(200);
    const run = await lastRun();
    expect(run.status).toBe("ENQUEUED");
    expect(JSON.stringify(run)).not.toContain(secret);          // execution log never stores the secret
    expect(run.result).toMatchObject({ url_host: "srucrm-test.vercel.app", secret_len: 48, secret_was_trimmed: false });
  });

  it("copy-paste defects in Vault (trailing newline, spaces, quotes, trailing slash) are cleaned so the request still authenticates", async () => {
    const secret = "q".repeat(40);
    for (const [url, vaultSecret] of [["https://srucrm-test.vercel.app/\n", `${secret}\n`], [" https://srucrm-test.vercel.app ", ` ${secret} `], ["\"https://srucrm-test.vercel.app\"", `"${secret}"`]]) {
      await setSecrets(url, vaultSecret);
      process.env.CRON_SECRET = secret;
      await call();
      const [c] = await captured();
      expect(c.url).toBe("https://srucrm-test.vercel.app/api/cron/webhook-retries");
      expect(c.headers.Authorization).toBe(`Bearer ${secret}`);
      expect(c.headers.Authorization).not.toMatch(/\s$/);
      const { POST } = await import("@/app/api/cron/webhook-retries/route");
      expect((await POST(new NextRequest(c.url, { method: "POST", headers: c.headers }))).status).toBe(200);
      expect((await lastRun()).result.secret_was_trimmed).toBe(true);
    }
  });

  it("a different secret on the Vercel side yields 401 secret_mismatch (and the fingerprints differ)", async () => {
    await setSecrets("https://srucrm-test.vercel.app", "a".repeat(40));
    process.env.CRON_SECRET = "b".repeat(40);
    await call();
    const [c] = await captured();
    const { POST } = await import("@/app/api/cron/webhook-retries/route");
    const res = await POST(new NextRequest(c.url, { method: "POST", headers: c.headers }));
    expect(res.status).toBe(401); expect(await res.json()).toEqual({ ok: false, reason: "secret_mismatch" });
  });

  it("uses the newest Vault copy when a name exists twice; rejects http:// and path URLs; reports missing secrets — without sending anything", async () => {
    await setSecrets("https://old.example.com", "old-secret-old-secret");
    await db.admin.query("insert into vault.secrets_store(name, decrypted_secret, updated_at) values ('crm_cron_secret','new-secret-new-secret', now() + interval '1 minute'), ('crm_app_url','https://new.example.com', now() + interval '1 minute')");
    await call();
    const [c] = await captured();
    expect(c.url).toBe("https://new.example.com/api/cron/webhook-retries"); expect(c.headers.Authorization).toBe("Bearer new-secret-new-secret");
    for (const bad of ["http://insecure.example.com", "https://x.example.com/some/path", "not a url"]) {
      await setSecrets(bad, "s".repeat(32)); expect(await call()).toBeNull();
      expect(await captured()).toHaveLength(0); expect((await lastRun()).status).toBe("FAILED");
    }
    await setSecrets(null, null); expect(await call()).toBeNull(); expect((await lastRun()).error).toMatch(/not set/);
  });

  it("rejects path injection and is serialised by an advisory lock", async () => {
    await setSecrets("https://srucrm-test.vercel.app", "z".repeat(32));
    await expect(db.admin.query("select public.crm_cron_call('x', '/api/leads/website')")).rejects.toThrow(/invalid cron path/);
    const holder = await db.newClient();
    await holder.query("begin"); await holder.query("select pg_advisory_xact_lock(hashtext('sru-cron:webhook-retries'))");
    expect(await call()).toBeNull(); expect((await lastRun()).status).toBe("SKIPPED");
    await holder.query("rollback"); await holder.end();
  });
});

describe("crm_cron_diagnose()", () => {
  it("reports lengths, flags and an 8-character fingerprint — never the secret", async () => {
    const secret = "d".repeat(44);
    await setSecrets("https://srucrm-test.vercel.app", `${secret}\n`);
    await db.admin.query("insert into net._http_response(id, status_code, content) values (1, 401, '{\"ok\":false,\"reason\":\"secret_mismatch\"}')");
    const d = (await db.admin.query("select public.crm_cron_diagnose() d")).rows[0].d;
    expect(d.crm_cron_secret).toMatchObject({ present: true, copies: 1, length: 45, clean_length: 44, has_outer_whitespace_or_quotes: true });
    expect(d.crm_cron_secret.fingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(d.crm_app_url).toMatchObject({ host: "srucrm-test.vercel.app", url_ok: true });
    expect(d.recent_responses[0]).toMatchObject({ status_code: 401 });
    expect(JSON.stringify(d)).not.toContain(secret);
    // fingerprint matches what the API computes from its own copy
    const { fingerprint } = await import("@/lib/server/cron-auth");
    expect(d.crm_cron_secret.fingerprint).toBe(fingerprint(secret));
  });
  it("is not callable by browsers or anon", async () => {
    const u = await createUser(db, "Counsellor D", "COUNSELLOR");
    await expect(db.as(u, (c) => c.query("select public.crm_cron_diagnose()"))).rejects.toThrow(/permission denied/);
    await expect(db.anon((c) => c.query("select public.crm_cron_diagnose()"))).rejects.toThrow(/permission denied/);
  });
});

describe("crm_claim_failed_webhooks() — retries are claimed atomically", () => {
  const seed = async (n: number) => {
    await db.admin.query("delete from public.webhook_events");
    for (let i = 0; i < n; i++) await db.admin.query("insert into public.webhook_events(provider, external_event_id, payload, status, attempts, next_retry_at) values ('WEBSITE', $1, '{}', 'FAILED', 2, now() - interval '1 minute')", ["claim-" + i]);
    await db.admin.query("insert into public.webhook_events(provider, external_event_id, payload, status, attempts, next_retry_at) values ('WEBSITE','capped','{}','FAILED',8,null), ('WEBSITE','future','{}','FAILED',3, now() + interval '1 hour'), ('WEBSITE','done','{}','PROCESSED',1,null)");
  };
  it("returns only due FAILED events (not capped, not future, not processed) and leases them so a second run gets none", async () => {
    await seed(5);
    const first = await db.service(async (c) => (await c.query("select * from public.crm_claim_failed_webhooks(50)")).rows);
    expect(first).toHaveLength(5);
    expect(new Set(first.map((r) => r.id)).size).toBe(5);
    const second = await db.service(async (c) => (await c.query("select * from public.crm_claim_failed_webhooks(50)")).rows);
    expect(second).toHaveLength(0);
  });
  it("concurrent claimers receive disjoint sets (no event, hence no lead, is processed twice)", async () => {
    await seed(40);
    const clients = await Promise.all([db.newClient(), db.newClient(), db.newClient(), db.newClient()]);
    const results = await Promise.all(clients.map(async (c) => { await c.query("set role service_role"); return (await c.query("select id from public.crm_claim_failed_webhooks(15)")).rows.map((r) => r.id as string); }));
    await Promise.all(clients.map((c) => c.end()));
    const all = results.flat();
    expect(all.length).toBe(40);
    expect(new Set(all).size).toBe(40);
  });
  it("an expired lease makes the event claimable again; browsers cannot claim", async () => {
    await seed(1);
    await db.service(async (c) => c.query("select * from public.crm_claim_failed_webhooks(10, 1)"));
    await db.admin.query("update public.webhook_events set next_retry_at = now() - interval '1 second' where external_event_id like 'claim-%'");
    expect(await db.service(async (c) => (await c.query("select * from public.crm_claim_failed_webhooks(10)")).rows)).toHaveLength(1);
    const u = await createUser(db, "Counsellor E", "COUNSELLOR");
    await expect(db.as(u, (c) => c.query("select * from public.crm_claim_failed_webhooks(10)"))).rejects.toThrow(/permission denied/);
  });
});
