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
  const mod = path === "db-compat" ? await import("@/app/api/admin/db-compat/route") : path === "imports" ? await import("@/app/api/admin/imports/route") : path === "imports/cleanup-preview" ? await import("@/app/api/admin/imports/cleanup-preview/route") : path === "imports/cleanup" ? await import("@/app/api/admin/imports/cleanup/route") : await import(`@/app/api/admin/test-data/${path}/route`);
  const url = `http://localhost/api/admin/${path.startsWith("imports") || path === "db-compat" ? "" : "test-data/"}${path}${method === "GET" && !path.startsWith("imports") ? `?batch=${ID}` : ""}`;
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

describe("Manage Imports routes are admin-only", () => {
  const imp: [string, string, object][] = [["imports", "GET", {}], ["imports/cleanup-preview", "POST", { batch_ids: [ID] }], ["imports/cleanup", "POST", { batch_ids: [ID], phrase: "DELETE IMPORTED LEADS", expected_leads: 1, expected_repeats: 0 }]];
  beforeEach(() => { session.user = null; session.role = "ADMIN"; rpcMock.mockReset(); });
  it("signed-out callers get 401 and counsellors 403, and the database is never reached", async () => {
    for (const [p, m, b] of imp) expect((await call(p, m, b)).status, p).toBe(401);
    session.user = { id: "c1" }; session.role = "COUNSELLOR";
    for (const [p, m, b] of imp) expect((await call(p, m, b)).status, p).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("an administrator's request is forwarded with the exact argument names the database expects", async () => {
    session.user = { id: "a1" }; rpcMock.mockResolvedValue({ data: { ok: 1 }, error: null });
    expect((await call("imports", "GET")).status).toBe(200); expect(rpcMock).toHaveBeenLastCalledWith("crm_import_batches_overview", {});
    await call("imports/cleanup-preview", "POST", { batch_ids: [ID] }); expect(rpcMock).toHaveBeenLastCalledWith("crm_import_cleanup_preview", { p_batches: [ID] });
    await call("imports/cleanup", "POST", { batch_ids: [ID], phrase: "DELETE IMPORTED LEADS", expected_leads: 4, expected_repeats: 1 });
    expect(rpcMock).toHaveBeenLastCalledWith("crm_import_cleanup_execute", { p_batches: [ID], p_phrase: "DELETE IMPORTED LEADS", p_expected_leads: 4, p_expected_repeats: 1 });
  });
  it("malformed requests (no batches, not UUIDs, too many, negative counts) are rejected before any database call", async () => {
    session.user = { id: "a1" }; rpcMock.mockReset();
    for (const b of [{ batch_ids: [] }, { batch_ids: ["x"] }, { batch_ids: Array(51).fill(ID) }, {}]) expect((await call("imports/cleanup-preview", "POST", b)).status).toBeGreaterThanOrEqual(400);
    expect((await call("imports/cleanup", "POST", { batch_ids: [ID], phrase: "x", expected_leads: -1, expected_repeats: 0 })).status).toBeGreaterThanOrEqual(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("the dashboard shows the Manage Imports button to administrators only", () => {
    const fs = require("node:fs") as typeof import("node:fs");
    const src = fs.readFileSync("src/components/dashboard/DashboardView.tsx", "utf8");
    expect(src).toMatch(/admin && <ManageImportsButton \/>/);
  });
});
