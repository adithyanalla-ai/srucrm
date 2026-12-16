import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { TestDb } from "./harness";

/** A real PostgREST in front of the test database, so RPC calls are resolved by NAMED arguments exactly as in Supabase. */
export const POSTGREST_BIN = process.env.POSTGREST_BIN ?? "/tmp/pgrst/postgrest";
export const hasPostgrest = fs.existsSync(POSTGREST_BIN);
const SECRET = "test-secret-test-secret-test-secret-123456";
const b64 = (o: object | Buffer) => Buffer.from(o instanceof Buffer ? o : JSON.stringify(o)).toString("base64url");
export const jwt = (claims: Record<string, unknown>) => { const h = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ ...claims, exp: Math.floor(Date.now() / 1000) + 3600 })}`; return `${h}.${crypto.createHmac("sha256", SECRET).update(h).digest("base64url")}`; };

export interface Rest { url: string; stop: () => Promise<void>; reload: (db: TestDb) => Promise<void>; get: (path: string, token?: string | null) => Promise<{ status: number; body: any }>; rpc: (fn: string, args: object, token?: string | null) => Promise<{ status: number; body: any }>; }
export async function startPostgrest(db: TestDb): Promise<Rest> {
  const port = 41000 + Math.floor(Math.random() * 9000);
  const env = { NODE_ENV: "test" as const, PATH: process.env.PATH ?? "", PGRST_DB_URI: `postgres://postgres:pw@localhost:${db.port}/crm`, PGRST_DB_SCHEMAS: "public", PGRST_DB_ANON_ROLE: "anon", PGRST_JWT_SECRET: SECRET, PGRST_SERVER_HOST: "127.0.0.1", PGRST_SERVER_PORT: String(port), PGRST_DB_POOL: "3" };
  const proc: ChildProcess = spawn(POSTGREST_BIN, [], { env, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { const r = await fetch(url + "/", { signal: AbortSignal.timeout(500) }); if (r.status < 500) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 100)); if (i === 99) throw new Error("postgrest did not start"); }
  return {
    url,
    stop: async () => { proc.kill("SIGTERM"); },
    // PostgREST reloads its schema cache on this notification (the same thing `NOTIFY pgrst, 'reload schema'` does in Supabase).
    reload: async (d) => { await d.admin.query("notify pgrst, 'reload schema'"); await new Promise((r) => setTimeout(r, 800)); },
    get: async (path, token) => { const r = await fetch(url + path, { headers: token ? { authorization: `Bearer ${token}` } : {} }); const t = await r.text(); let body: any = t; try { body = JSON.parse(t); } catch { /* plain */ } return { status: r.status, body }; },
    rpc: async (fn, args, token) => {
      const r = await fetch(`${url}/rpc/${fn}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(args) });
      const t = await r.text(); let body: any = t; try { body = JSON.parse(t); } catch { /* plain text */ }
      return { status: r.status, body };
    },
  };
}
