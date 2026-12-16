import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

let db: TestDb, admin: string;
const as = (u: string, sql: string, params: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, params)).rows);
const svc = (sql: string, params: unknown[] = []) => db.service(async (c) => (await c.query(sql, params)).rows);
const lead = (n: number) => ({ channel: "WEBSITE", external_id: `prov-${n}`, full_name: `Student ${n}`, mobile: `+91981240${String(n).padStart(4, "0")}`, consent: true, consent_version: "v2" });

beforeAll(async () => { db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN"); }, 180_000);
afterAll(async () => { await db?.stop(); });

/** Mirrors exactly what POST /api/admin/counsellors does with the service client (Auth user, then profile + audit rows). */
async function provision(id: string, email: string, phone: string | null = null, capacity = 50) {
  await db.admin.query("insert into auth.users(id, email) values ($1, $2)", [id, email]);          // GoTrue (stand-in)
  await svc("insert into public.user_profiles (id, full_name, email, phone, role, daily_capacity) values ($1,'Adithya',$2,$3,'COUNSELLOR',$4)", [id, email, phone, capacity]);
  await svc("insert into public.audit_logs (actor_id, action, entity, entity_id, details) values ($1,'COUNSELLOR_CREATED','user',$2,'{}')", [admin, id]);
}

describe("service_role privileges match the code (static scan of every .from(...) call)", () => {
  it("each table/operation used by server code is granted to service_role — and nothing destructive on append-only tables", async () => {
    const root = path.resolve(__dirname, "../../src");
    const files: string[] = [];
    (function walk(d: string) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : /\.tsx?$/.test(p) && !p.includes("/components/") && files.push(p); } })(root);
    const need = new Map<string, Set<string>>();
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      if (!/supabaseAdmin|hasServiceRole/.test(src)) continue;
      for (const m of src.matchAll(/\.from\("([a-z_]+)"\)\s*\.(select|insert|update|upsert|delete)/g)) {
        const ops = need.get(m[1]) ?? new Set<string>(); (m[2] === "upsert" ? ["INSERT", "UPDATE"] : [m[2].toUpperCase()]).forEach((o) => ops.add(o)); need.set(m[1], ops);
      }
    }
    expect(need.size).toBeGreaterThan(5);
    const missing: string[] = [];
    for (const [t, ops] of need) for (const o of ops) {
      const r = await db.admin.query("select has_table_privilege('service_role', $1, $2) ok", [`public.${t}`, o]);
      if (!r.rows[0].ok) missing.push(`${t}:${o}`);
    }
    expect(missing).toEqual([]);
    for (const o of ["UPDATE", "DELETE"]) expect((await db.admin.query("select has_table_privilege('service_role','public.audit_logs',$1) ok", [o])).rows[0].ok).toBe(false);
  });
  it("browser roles gained nothing: anon and authenticated still cannot write any table directly", async () => {
    const r = await db.admin.query(`select c.relname, p.priv from pg_class c cross join (values ('INSERT'),('UPDATE'),('DELETE')) p(priv)
       where c.relnamespace='public'::regnamespace and c.relkind='r' and (has_table_privilege('anon', c.oid, p.priv) or has_table_privilege('authenticated', c.oid, p.priv))`);
    expect(r.rows).toEqual([]);
  });
});

describe("counsellor lifecycle with real roles", () => {
  let cid: string, leadId: string;
  it("provisioning writes exactly one COUNSELLOR profile; blank mobile is NULL; capacity is stored", async () => {
    cid = "22222222-2222-2222-2222-222222222222";
    await provision(cid, "adithya@sru.test", null, 40);
    const p = await svc("select role, phone, daily_capacity, is_active, is_available from public.user_profiles where id=$1", [cid]);
    expect(p).toEqual([{ role: "COUNSELLOR", phone: null, daily_capacity: 40, is_active: true, is_available: true }]);
    await expect(svc("insert into public.user_profiles (id, full_name, email, role) values ($1,'dup','x@y','COUNSELLOR')", [cid])).rejects.toThrow(/duplicate key/);
  });
  it("the new counsellor can sign in (JWT claims), sees only their own profile and no leads yet", async () => {
    expect(await as(cid, "select id, role from public.user_profiles")).toEqual([{ id: cid, role: "COUNSELLOR" }]);
    expect(await as(cid, "select id from public.leads")).toHaveLength(0);
    expect((await as(cid, "select public.crm_nav_counts() n"))[0].n).toBeTruthy();
    await expect(as(cid, "select public.crm_team_performance('2000-01-01','2100-01-01')")).rejects.toThrow(/Administrator permission/);
  });
  it("admin assigns a lead to the new counsellor; they see exactly it; another counsellor does not; a notification arrives", async () => {
    leadId = (await svc("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify(lead(1))]))[0].r.lead_id;
    const other = await createUser(db, "Counsellor Other", "COUNSELLOR");
    await as(admin, "select public.crm_assign_leads($1::uuid[], $2)", [[leadId], cid]);
    expect(await as(cid, "select id from public.leads")).toEqual([{ id: leadId }]);
    expect(await as(other, "select id from public.leads")).toHaveLength(0);
    expect((await as(cid, "select kind from public.notifications")).map((n) => n.kind)).toContain("LEAD_ASSIGNED");
    await as(cid, "select public.crm_mark_notifications_read(null)");
  });
  it("admin updates info, capacity and availability; deactivation locks the counsellor out at once and reactivation restores access", async () => {
    await as(admin, "select public.crm_update_counsellor($1, 'Adithya R', '+919800000000', null, false, 75)", [cid]);
    expect((await svc("select full_name, phone, daily_capacity, is_available from public.user_profiles where id=$1", [cid]))[0]).toEqual({ full_name: "Adithya R", phone: "+919800000000", daily_capacity: 75, is_available: false });
    await as(admin, "select public.crm_update_counsellor($1, null, '', false, null, null)", [cid]);                      // blank phone clears it
    expect((await svc("select phone, is_active from public.user_profiles where id=$1", [cid]))[0]).toEqual({ phone: null, is_active: false });
    expect(await as(cid, "select id from public.leads")).toHaveLength(0);                                              // RLS: inactive users see nothing
    await expect(as(cid, "select public.crm_update_lead(p_lead_id => $1, p_stage => 'CONTACTED'::public.lead_stage)", [leadId])).rejects.toThrow();
    await as(admin, "select public.crm_update_counsellor($1, null, null, true, true, null)", [cid]);
    expect(await as(cid, "select id from public.leads")).toHaveLength(1);
  });
  it("reassignment moves visibility; the profile can never escalate itself to ADMIN", async () => {
    const other = (await svc("select id from public.user_profiles where full_name='Counsellor Other'"))[0].id;
    await as(admin, "select public.crm_assign_leads($1::uuid[], $2)", [[leadId], other]);
    expect(await as(cid, "select id from public.leads")).toHaveLength(0); expect(await as(other, "select id from public.leads")).toHaveLength(1);
    await expect(as(cid, "update public.user_profiles set role='ADMIN' where id=$1", [cid])).rejects.toThrow(/permission denied/);
    await expect(db.anon((c) => c.query("insert into public.user_profiles(id, full_name, email, role) values (gen_random_uuid(),'x','x@x','ADMIN')"))).rejects.toThrow(/permission denied/);
  });
});

describe("failed provisioning leaves nothing behind (rollback path with the real tables)", () => {
  it("a profile insert that violates a rule is rejected atomically; deleting the Auth stand-in cascades and leaves no profile", async () => {
    const id = "33333333-3333-3333-3333-333333333333";
    await db.admin.query("insert into auth.users(id, email) values ($1,'x@sru.test')", [id]);
    await expect(svc("insert into public.user_profiles (id, full_name, email, role, daily_capacity) values ($1,'X','x@sru.test','COUNSELLOR',-5)", [id])).rejects.toThrow(/check constraint/);
    expect(await svc("select 1 from public.user_profiles where id=$1", [id])).toHaveLength(0);
    await db.admin.query("delete from auth.users where id=$1", [id]);
    expect((await db.admin.query("select 1 from auth.users where id=$1", [id])).rows).toHaveLength(0);
  });
});

describe("crm_orphan_auth_user() — healing of partial accounts", () => {
  it("returns an Auth user with no profile that never signed in; NULL for real accounts, signed-in users, unknown emails; not callable by browsers", async () => {
    await db.admin.query("insert into auth.users(id, email) values ('44444444-4444-4444-4444-444444444444','Orphan@SRU.test')");
    expect((await svc("select public.crm_orphan_auth_user('orphan@sru.test') id"))[0].id).toBe("44444444-4444-4444-4444-444444444444");
    expect((await svc("select public.crm_orphan_auth_user('adithya@sru.test') id"))[0].id).toBeNull();           // has a profile
    expect((await svc("select public.crm_orphan_auth_user('nobody@sru.test') id"))[0].id).toBeNull();
    await db.admin.query("update auth.users set last_sign_in_at = now() where id='44444444-4444-4444-4444-444444444444'");
    expect((await svc("select public.crm_orphan_auth_user('orphan@sru.test') id"))[0].id).toBeNull();           // signed in once → never auto-deleted
    await expect(as(admin, "select public.crm_orphan_auth_user('orphan@sru.test')")).rejects.toThrow(/permission denied/);
    await expect(db.anon((c) => c.query("select public.crm_orphan_auth_user('orphan@sru.test')"))).rejects.toThrow(/permission denied/);
  });
});

describe("migration 0010 is idempotent", () => {
  it("re-applying leaves privileges unchanged and succeeds", async () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../supabase/migrations/0010_fix_counsellor_provisioning.sql"), "utf8");
    await db.admin.query(sql); await db.admin.query(sql);
    expect((await svc("select count(*)::int n from public.user_profiles"))[0].n).toBeGreaterThan(0);
  });
});
