import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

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
const call = async (which: "delete" | "delete-preview", body: unknown) => {
  const mod = which === "delete" ? await import("@/app/api/admin/leads/delete/route") : await import("@/app/api/admin/leads/delete-preview/route");
  return (mod.POST as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest(`http://localhost/api/admin/leads/${which}`, { method: "POST", body: JSON.stringify(body) }));
};

describe("lead deletion routes are admin-only and validated", () => {
  beforeEach(() => { session.user = null; session.role = "ADMIN"; rpcMock.mockReset(); rpcMock.mockResolvedValue({ data: { deleted: 1 }, error: null }); });
  it("signed-out callers get 401 and never reach the database", async () => {
    for (const w of ["delete", "delete-preview"] as const) expect((await call(w, { lead_ids: [ID] })).status).toBe(401);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("counsellors get 403 and never reach the database", async () => {
    session.user = { id: "c1" }; session.role = "COUNSELLOR";
    for (const w of ["delete", "delete-preview"] as const) expect((await call(w, { lead_ids: [ID], phrase: "DELETE LEADS" })).status).toBe(403);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("tampered ids, empty or oversized lists and bad scopes are rejected before any RPC", async () => {
    session.user = { id: "a1" };
    for (const b of [{ lead_ids: ["x"], phrase: "DELETE LEADS" }, { lead_ids: [], phrase: "DELETE LEADS" }, { lead_ids: Array(501).fill(ID), phrase: "DELETE LEADS" }, { lead_ids: [ID], phrase: "DELETE LEADS", scope: "EVERYTHING" }])
      expect((await call("delete", b)).status).toBeGreaterThanOrEqual(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("an admin's valid request is forwarded to the database function, which re-checks everything", async () => {
    session.user = { id: "a1" };
    expect((await call("delete", { lead_ids: [ID], phrase: "DELETE LEAD", confirm_activity: true, reason: "dup" })).status).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith("crm_lead_delete_execute", { p_lead_ids: [ID], p_scope: "PRODUCTION", p_phrase: "DELETE LEAD", p_confirm_activity: true, p_reason: "dup" });
  });
});
