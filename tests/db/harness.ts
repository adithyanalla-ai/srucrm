import EmbeddedPostgres from "embedded-postgres";
import { Client } from "pg";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";

/**
 * Asks the OS for a free TCP port (instead of guessing a random one). A guessed port could collide with another embedded database started in
 * the same test (two startDb() calls) or by a parallel test file — the cause of the intermittent "Unknown Error undefined" start failure.
 */
export const freePort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer(); s.unref(); s.on("error", reject);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");

const SUPABASE_STUBS = `
create schema if not exists extensions;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text, last_sign_in_at timestamptz);
create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', ''))::uuid $$;
do $$ begin
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
exception when duplicate_object then null; end $$;
grant usage on schema public, auth, extensions to anon, authenticated, service_role;
-- No default privileges on tables/sequences either: every grant must come from the migrations (as on a hardened Supabase project).
-- NOTE: no default EXECUTE grants on functions: production grants them only through the migrations, so tests must not mask missing grants.
create publication supabase_realtime;
`;

export interface TestDb {
  admin: Client;
  stop: () => Promise<void>;
  /** Run SQL as an authenticated user (RLS enforced). */
  as: <T>(userId: string, fn: (c: Client) => Promise<T>) => Promise<T>;
  /** Run SQL as the service role (server adapters). */
  service: <T>(fn: (c: Client) => Promise<T>) => Promise<T>;
  /** Run SQL as the unauthenticated `anon` role. */
  anon: <T>(fn: (c: Client) => Promise<T>) => Promise<T>;
  newClient: () => Promise<Client>;
  port: number;
}

/** upTo: apply only migrations whose file name sorts <= this prefix (e.g. "0011") to reproduce an older production database. */
export async function startDb(opts: { upTo?: string } = {}): Promise<TestDb> {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "sru-pg-"));
  fs.chmodSync(parent, 0o777); // Postgres refuses to run as root; embedded-postgres drops to the "postgres" user when needed
  const dir = path.join(parent, "data");
  const port = await freePort();
  const pg = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("crm");
  const mk = async () => {
    const c = new Client({ host: "localhost", port, user: "postgres", password: "pw", database: "crm" });
    await c.connect();
    return c;
  };
  const admin = await mk();
  await admin.query(SUPABASE_STUBS);
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && (!opts.upTo || f.slice(0, opts.upTo.length) <= opts.upTo)).sort();
  for (const f of files) {
    try {
      await admin.query(fs.readFileSync(path.join(MIGRATIONS, f), "utf8"));
    } catch (e) {
      throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
    }
  }
  const scoped = async <T>(role: string, sub: string | null, fn: (c: Client) => Promise<T>) => {
    const c = await mk();
    try {
      await c.query("begin");
      await c.query(`set local role ${role}`);
      // Same GUCs PostgREST sets for a verified JWT.
      const claims = sub ? { sub, role, aud: "authenticated" } : { role };
      await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      if (sub) await c.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
      const r = await fn(c);
      await c.query("commit");
      return r;
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  };
  return {
    admin,
    port,
    as: (u, fn) => scoped("authenticated", u, fn),
    service: (fn) => scoped("service_role", null, fn),
    anon: (fn) => scoped("anon", null, fn),
    newClient: mk,
    stop: async () => {
      await admin.end();
      await pg.stop();
      fs.rmSync(parent, { recursive: true, force: true });
    },
  };
}

export async function createUser(db: TestDb, name: string, role: "ADMIN" | "COUNSELLOR", extra: { capacity?: number } = {}) {
  const r = await db.admin.query("insert into auth.users (id, email) values (gen_random_uuid(), $1) returning id", [`${name.toLowerCase().replace(/\W+/g, ".")}@sru.test`]);
  const id = r.rows[0].id as string;
  await db.admin.query("insert into public.user_profiles (id, full_name, email, role, daily_capacity) values ($1,$2,$3,$4,$5)", [
    id, name, `${name.toLowerCase().replace(/\W+/g, ".")}@sru.test`, role, extra.capacity ?? 50,
  ]);
  return id;
}

/** Applies one migration file by prefix (e.g. "0013") to an existing test database, exactly as the Supabase SQL Editor would (one script). */
export async function applyMigration(db: TestDb, prefix: string) {
  const f = fs.readdirSync(MIGRATIONS).find((n) => n.startsWith(prefix) && n.endsWith(".sql"));
  if (!f) throw new Error(`no migration ${prefix}`);
  await db.admin.query(fs.readFileSync(path.join(MIGRATIONS, f), "utf8"));
}
