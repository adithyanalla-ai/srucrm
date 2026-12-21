import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = { user: null as null | { id: string }, role: "COUNSELLOR" as string };
const rpcMock = vi.fn(); const adminRpc = vi.fn(); const removeMock = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: session.user ? { id: session.user.id, role: session.role, is_active: true, full_name: "T" } : null }) }) }) }),
    rpc: rpcMock,
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ hasServiceRole: () => true, supabaseAdmin: () => ({ rpc: adminRpc, storage: { from: () => ({ remove: removeMock }) } }) }));
const ID = "33333333-3333-4333-8333-333333333333", OTHER = "44444444-4444-4444-8444-444444444444";
const route = () => import("@/app/api/applications/[id]/removal/route");
const post = async (b: unknown) => (await route()).POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(b) }) as never, { params: Promise.resolve({ id: ID }) });
const get = async () => (await route()).GET(new NextRequest("http://localhost/x") as never, { params: Promise.resolve({ id: ID }) });

describe("application removal route", () => {
  beforeEach(() => { session.user = null; session.role = "COUNSELLOR"; rpcMock.mockReset(); adminRpc.mockReset(); removeMock.mockReset(); removeMock.mockResolvedValue({ error: null }); });
  it("signed-out callers get 401 and never reach the database", async () => { expect((await get()).status).toBe(401); expect((await post({ action: "DELETE", reference: "X" })).status).toBe(401); expect(rpcMock).not.toHaveBeenCalled(); });
  it("preview is a read-only call to the database verdict", async () => {
    session.user = { id: "c1" }; rpcMock.mockResolvedValue({ data: { verdict: "DELETE", can_act: true }, error: null });
    const r = await get(); expect(r.status).toBe(200); expect(rpcMock).toHaveBeenCalledWith("crm_application_delete_preview", { p_app: ID });
  });
  it("rejects unknown actions and oversize reasons before any RPC", async () => {
    session.user = { id: "c1" };
    expect((await post({ action: "ERASE", reference: "X" })).status).toBe(422); expect((await post({ action: "CANCEL", reference: "X", reason: "x".repeat(301) })).status).toBe(422);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("DELETE calls only crm_application_delete (reference as confirmation), then drains the storage queue; a storage failure does not undo the deletion", async () => {
    session.user = { id: "c1" }; rpcMock.mockResolvedValue({ data: { action: "DELETED", files_queued: 1 }, error: null });
    adminRpc.mockImplementation(async (fn: string) => fn === "crm_storage_cleanup_claim" ? { data: [{ id: OTHER, bucket: "application-documents", path: `${ID}/photo/a.jpg` }], error: null } : { data: null, error: null });
    removeMock.mockResolvedValue({ error: { message: "storage down" } });
    const r = await post({ action: "DELETE", reference: "SRU-APP-2027-000001", reason: "mistake" });
    expect(r.status).toBe(200); expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(rpcMock).toHaveBeenCalledWith("crm_application_delete", { p_app: ID, p_reason: "mistake", p_expected_reference: "SRU-APP-2027-000001" });
    expect(adminRpc).toHaveBeenCalledWith("crm_storage_cleanup_fail", expect.objectContaining({ p_id: OTHER }));                 // stays queued for the cron retry
    expect(adminRpc).not.toHaveBeenCalledWith("crm_storage_cleanup_done", expect.anything());
  });
  it("CANCEL calls crm_application_cancel and never touches storage", async () => {
    session.user = { id: "a1" }; session.role = "ADMIN"; rpcMock.mockResolvedValue({ data: { action: "CANCELLED" }, error: null });
    const r = await post({ action: "CANCEL", reference: "SRU-APP-2027-000002", reason: "Student withdrew by phone" });
    expect(r.status).toBe(200); expect(rpcMock).toHaveBeenCalledWith("crm_application_cancel", { p_app: ID, p_reason: "Student withdrew by phone", p_expected_reference: "SRU-APP-2027-000002" });
    expect(adminRpc).not.toHaveBeenCalled(); expect(removeMock).not.toHaveBeenCalled();
  });
  it("database refusals (protected, not yours, missing reason) are returned as errors, never as success, and storage is not touched", async () => {
    session.user = { id: "c1" };
    rpcMock.mockResolvedValue({ data: null, error: { code: "P0001", message: "This application is protected because a payment is recorded." } });
    const r = await post({ action: "DELETE", reference: "X" }); expect(r.status).toBe(422); expect((await r.json()).message).toMatch(/protected/); expect(adminRpc).not.toHaveBeenCalled();
    rpcMock.mockResolvedValue({ data: null, error: { code: "42501", message: "Application not found or access denied" } });
    expect((await post({ action: "DELETE", reference: "X" })).status).toBe(403);
  });
  it("the storage purge refuses a path outside an application folder or another bucket", async () => {
    const { purgeStorageQueue } = await import("@/lib/server/storage-cleanup");
    adminRpc.mockImplementation(async (fn: string) => fn === "crm_storage_cleanup_claim" ? { data: [
      { id: "1", bucket: "application-documents", path: "../../etc/passwd" }, { id: "2", bucket: "public-assets", path: `${ID}/x.jpg` }, { id: "3", bucket: "application-documents", path: "plain.jpg" },
      { id: "4", bucket: "application-documents", path: `${ID}/photo/ok.jpg` }], error: null } : { data: null, error: null });
    removeMock.mockResolvedValue({ error: null });
    const r = await purgeStorageQueue(); expect(r).toEqual({ claimed: 4, removed: 1, failed: 3 }); expect(removeMock).toHaveBeenCalledTimes(1); expect(removeMock).toHaveBeenCalledWith([`${ID}/photo/ok.jpg`]);
  });
  it("DELETE_WITH_LEAD calls only the combined RPC and drains the storage queue; REQUEST_LEAD_DELETE only files a request and never touches storage", async () => {
    session.user = { id: "a1" }; session.role = "ADMIN"; rpcMock.mockResolvedValue({ data: { action: "DELETED_WITH_LEAD", files_queued: 0 }, error: null }); adminRpc.mockResolvedValue({ data: [], error: null });
    expect((await post({ action: "DELETE_WITH_LEAD", reference: "SRU-APP-2027-000003", reason: "created by mistake" })).status).toBe(200);
    expect(rpcMock).toHaveBeenCalledTimes(1); expect(rpcMock).toHaveBeenCalledWith("crm_application_delete_with_lead", { p_app: ID, p_reason: "created by mistake", p_expected_reference: "SRU-APP-2027-000003" });
    expect(adminRpc).toHaveBeenCalledWith("crm_storage_cleanup_claim", expect.anything());
    rpcMock.mockReset(); adminRpc.mockReset(); session.role = "COUNSELLOR"; rpcMock.mockResolvedValue({ data: { action: "REQUESTED", request_id: OTHER }, error: null });
    expect((await post({ action: "REQUEST_LEAD_DELETE", reference: "SRU-APP-2027-000003" })).status).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith("crm_application_lead_request", { p_app: ID, p_reason: null, p_expected_reference: "SRU-APP-2027-000003" });
    expect(adminRpc).not.toHaveBeenCalled();
  });
  it("a counsellor refused by the database for the combined delete gets an error, not success", async () => {
    session.user = { id: "c1" }; rpcMock.mockResolvedValue({ data: null, error: { code: "42501", message: "permission denied for function crm_application_delete_with_lead" } });
    const r = await post({ action: "DELETE_WITH_LEAD", reference: "X" }); expect(r.status).toBe(403); expect(adminRpc).not.toHaveBeenCalled();
    rpcMock.mockResolvedValue({ data: null, error: { code: "P0001", message: "The student record cannot be deleted: calls are recorded." } });
    const q = await post({ action: "DELETE_WITH_LEAD", reference: "X" }); expect(q.status).toBe(422); expect((await q.json()).message).toMatch(/calls are recorded/);
  });
});
