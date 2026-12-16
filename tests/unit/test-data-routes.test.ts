import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { describeDbError } from "@/hooks/useData";
import { scopeFlag } from "@/components/dashboard/parts";

const session = { user: null as null | { id: string }, role: "ADMIN" as string };
const rpcMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: session.user ? { id: session.user.id, role: session.role, is_active: true, full_name: "T" } : null }) }) }) }),
    rpc: rpcMock,
  }),
}));
const ID = "11111111-1111-4111-8111-111111111111";
const call = async (path: string, method: string, body?: unknown) => {
  const mod = path === "db-compat" ? await import("@/app/api/admin/db-compat/route") : await import(`@/app/api/admin/test-data/${path}/route`);
  const url = `http://localhost/api/admin/test-data/${path}${method === "GET" ? `?batch=${ID}` : ""}`;
  const req = new NextRequest(url, { method, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  return mod[method](req) as Promise<Response>;
};
const routes: [string, string][] = [["preview", "GET"], ["audit", "GET"], ["db-compat", "GET"], ["execute", "POST"], ["flag", "POST"]];

describe("test-data management routes are admin-only", () => {
  beforeEach(() => { session.user = null; session.role = "ADMIN"; rpcMock.mockReset(); });
  it("signed-out callers get 401 without reaching the database", async () => {
    for (const [p, m] of routes) expect((await call(p, m)).status, p).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("counsellors get 403 without reaching the database", async () => {
    session.user = { id: "c1" }; session.role = "COUNSELLOR";
    for (const [p, m] of routes) expect((await call(p, m, { batch_id: ID, phrase: "DELETE TEST DATA", expected_leads: 1, is_test: true })).status, p).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("an admin's malformed cleanup request is rejected before any RPC", async () => {
    session.user = { id: "a1" };
    expect((await call("execute", "POST", { batch_id: "nope", phrase: "x" })).status).toBeGreaterThanOrEqual(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("an admin's valid request is forwarded to the database function, which enforces the phrase", async () => {
    session.user = { id: "a1" }; rpcMock.mockResolvedValue({ data: { leads_deleted: 1 }, error: null });
    const r = await call("execute", "POST", { batch_id: ID, phrase: "DELETE TEST DATA", expected_leads: 1 });
    expect(r.status).toBe(200); expect(rpcMock).toHaveBeenCalledWith("crm_test_cleanup_execute", expect.objectContaining({ p_batch: ID, p_phrase: "DELETE TEST DATA" }));
  });
});

describe("db-compat route", () => {
  beforeEach(() => { session.user = { id: "a1" }; session.role = "ADMIN"; rpcMock.mockReset(); });
  it("reports an unapplied migration instead of failing or returning zeros", async () => {
    rpcMock.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function public.crm_schema_compat without parameters in the schema cache" } });
    const r = await call("db-compat", "GET"); const j = await r.json();
    expect(r.status).toBe(200); expect(j.data).toMatchObject({ ok: false, required_migration: "0013_fix_scoped_dashboard_functions.sql" });
  });
  it("passes the database report through untouched", async () => {
    rpcMock.mockResolvedValue({ data: { ok: true, missing: [] }, error: null });
    expect((await (await call("db-compat", "GET")).json()).data).toEqual({ ok: true, missing: [] });
  });
});
describe("dashboard error handling and scope mapping", () => {
  it("turns a missing-function error into an actionable migration message that names only the function", () => {
    const m = describeDbError({ code: "PGRST202", message: "Could not find the function public.crm_dashboard_stats(p_from, p_scope, p_to) in the schema cache" });
    expect(m).toMatch(/Database update required/); expect(m).toContain("crm_dashboard_stats"); expect(m).toContain("0013_fix_scoped_dashboard_functions.sql");
  });
  it("leaves ordinary errors untouched", () => { expect(describeDbError({ message: "Administrator permission is required" })).toBe("Administrator permission is required"); });
  it("maps the selector values to the is_synthetic filter", () => { expect([scopeFlag("PRODUCTION"), scopeFlag("TEST"), scopeFlag("ALL")]).toEqual([false, true, null]); });
});
