import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const session = { user: null as null | { id: string }, role: "COUNSELLOR" as string };
const rpcMock = vi.fn(); const adminRpc = vi.fn(); const listMock = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    from: (t: string) => t === "user_profiles"
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: session.user ? { id: session.user.id, role: session.role, is_active: true, full_name: "T" } : null }) }) }) }
      : { select: () => ({ order: () => ({ limit: listMock }) }) },
    rpc: rpcMock,
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ hasServiceRole: () => true, supabaseAdmin: () => ({ rpc: adminRpc, storage: { from: () => ({ remove: vi.fn() }) } }) }));
const RID = "55555555-5555-4555-8555-555555555555";
const item = () => import("@/app/api/applications/lead-deletion-requests/[requestId]/route");
const post = async (b: unknown) => (await item()).POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(b) }) as never, { params: Promise.resolve({ requestId: RID }) });

describe("lead deletion request routes", () => {
  beforeEach(() => { session.user = null; session.role = "ADMIN"; rpcMock.mockReset(); adminRpc.mockReset(); listMock.mockReset(); adminRpc.mockResolvedValue({ data: [], error: null }); });
  it("require sign-in; list reads through the caller's own session (RLS decides what they see)", async () => {
    expect((await post({ decision: "APPROVE" })).status).toBe(401);
    const list = await import("@/app/api/applications/lead-deletion-requests/route");
    expect((await list.GET(new NextRequest("http://localhost/x") as never, { params: Promise.resolve({}) })).status).toBe(401);
    session.user = { id: "c1" }; listMock.mockResolvedValue({ data: [{ id: RID }], error: null });
    const r = await list.GET(new NextRequest("http://localhost/x") as never, { params: Promise.resolve({}) }); expect(r.status).toBe(200); expect((await r.json()).data).toHaveLength(1);
  });
  it("rejects an unknown decision before any RPC", async () => { session.user = { id: "a1" }; expect((await post({ decision: "ERASE" })).status).toBe(422); expect(rpcMock).not.toHaveBeenCalled(); });
  it("APPROVE and REJECT call only the decision RPC; approval drains the storage queue, rejection does not", async () => {
    session.user = { id: "a1" }; rpcMock.mockResolvedValue({ data: { status: "APPROVED" }, error: null });
    expect((await post({ decision: "APPROVE", note: "ok" })).status).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith("crm_application_lead_request_decide", { p_request: RID, p_approve: true, p_note: "ok" }); expect(adminRpc).toHaveBeenCalledWith("crm_storage_cleanup_claim", expect.anything());
    rpcMock.mockClear(); adminRpc.mockClear(); rpcMock.mockResolvedValue({ data: { status: "REJECTED" }, error: null });
    expect((await post({ decision: "REJECT" })).status).toBe(200); expect(rpcMock).toHaveBeenCalledWith("crm_application_lead_request_decide", { p_request: RID, p_approve: false, p_note: null }); expect(adminRpc).not.toHaveBeenCalled();
  });
  it("WITHDRAW calls the withdraw RPC; a counsellor refused by the database for APPROVE gets an error", async () => {
    session.user = { id: "c1" }; session.role = "COUNSELLOR"; rpcMock.mockResolvedValue({ data: { status: "CANCELLED" }, error: null });
    expect((await post({ decision: "WITHDRAW" })).status).toBe(200); expect(rpcMock).toHaveBeenCalledWith("crm_application_lead_request_withdraw", { p_request: RID });
    rpcMock.mockResolvedValue({ data: null, error: { code: "42501", message: "Administrator permission required" } });
    expect((await post({ decision: "APPROVE" })).status).toBe(403);
  });
  it("a failed approval (the student gained history) is reported as an error and the storage queue is not drained", async () => {
    session.user = { id: "a1" }; rpcMock.mockResolvedValue({ data: null, error: { code: "P0001", message: "The student record cannot be deleted: calls are recorded." } });
    const r = await post({ decision: "APPROVE" }); expect(r.status).toBe(422); expect(adminRpc).not.toHaveBeenCalled();
  });
});
