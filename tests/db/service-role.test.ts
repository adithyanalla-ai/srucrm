import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

/**
 * Everything the Next.js server does with the Supabase SECRET key (service_role) outside of SECURITY DEFINER RPCs.
 * These are PostgREST table operations, so they need explicit table privileges: bypassing RLS is not the same as having GRANTs.
 */
let db: TestDb, admin: string;
const svc = (sql: string, params: unknown[] = []) => db.service(async (c) => (await c.query(sql, params)).rows);

beforeAll(async () => { db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN"); }, 180_000);
afterAll(async () => { await db?.stop(); });

describe("service_role table privileges used by server code", () => {
  it("counsellor provisioning: insert user_profiles + audit_logs, read profile back", async () => {
    await db.admin.query("insert into auth.users(id, email) values ('11111111-1111-1111-1111-111111111111','new@sru.test')");
    await svc("insert into public.user_profiles (id, full_name, email, phone, role, daily_capacity) values ('11111111-1111-1111-1111-111111111111','New C','new@sru.test',null,'COUNSELLOR',50)");
    await svc("insert into public.audit_logs (actor_id, action, entity, entity_id, details) values ($1,'COUNSELLOR_CREATED','user','x','{}')", [admin]);
    expect(await svc("select role from public.user_profiles where email='new@sru.test'")).toEqual([{ role: "COUNSELLOR" }]);
  });
  it("webhook pipeline: webhook_events insert/select/update, integration_settings, notifications upsert, admin lookup", async () => {
    await svc("insert into public.webhook_events (provider, external_event_id, event_type, payload, status) values ('WEBSITE','e1','t','{}','RECEIVED')");
    await svc("update public.webhook_events set status='FAILED', attempts=1 where external_event_id='e1'");
    expect((await svc("select status from public.webhook_events where external_event_id='e1'"))[0].status).toBe("FAILED");
    await svc("update public.integration_settings set status='CONNECTED' where provider='WEBSITE'");
    expect(await svc("select provider from public.integration_settings")).not.toHaveLength(0);
    await svc("select id from public.user_profiles where role='ADMIN' and is_active");
    const ins = () => svc("insert into public.notifications (user_id, kind, title, body, dedupe_key) values ($1,'INTEGRATION_ERROR','t','b','d1')", [admin]);
    await ins();
    await expect(ins()).rejects.toMatchObject({ code: "23505" });   // same-day repeat is a unique violation the app ignores (ON CONFLICT cannot target the partial index)
    await expect(svc("insert into public.notifications (user_id, kind, title, body, dedupe_key) values ($1,'INTEGRATION_ERROR','t','b','d2') on conflict (user_id, dedupe_key) do nothing", [admin])).rejects.toMatchObject({ code: "42P10" });
  });
  it("cron log, exports and AI-calling webhook tables", async () => {
    const r = await svc("insert into public.cron_job_runs(job) values ('webhook-retries:run') returning id");
    await svc("update public.cron_job_runs set status='OK', finished_at=now() where id=$1", [r[0].id]);
    await svc("select id from public.leads limit 1");
    await svc("select id from public.whatsapp_conversations limit 1");
    await svc("select id from public.follow_ups limit 1");
    await svc("select id from public.call_logs limit 1");
  });
});
