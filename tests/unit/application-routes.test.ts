import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const session = { user: null as null | { id: string }, role: "ADMIN" as string };
const rpcMock = vi.fn(); const leadRow = { data: { full_name: "Asha Verma", mobile: "+919876543210", alternate_mobile: null, email: null, state: null, district: null, programme: "B.Tech", qualification: null, stream: null, preferred_language: null, acquisition_source: "MANUAL", is_synthetic: false } as Record<string, unknown> | null };
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    from: (t: string) => ({ select: () => ({ eq: (_c: string, v: unknown) => ({ maybeSingle: async () => (t === "user_profiles" ? { data: session.user ? { id: session.user.id, role: session.role, is_active: true, full_name: "T" } : null } : { data: null }), is: () => ({ maybeSingle: async () => leadRow }) , v }) }) }),
    rpc: rpcMock,
  }),
}));
const call = async (body: unknown) => (await import("@/app/api/applications/route")).POST(new NextRequest("http://localhost/api/applications", { method: "POST", body: JSON.stringify(body) }) as never, { params: Promise.resolve({}) } as never) as unknown as Response;
const LEAD = "11111111-1111-4111-8111-111111111111", ANA = "22222222-2222-4222-8222-222222222222";
const student = { full_name: "Priya Nair", mobile: "98765 43210", programme: "B.Tech" };

describe("POST /api/applications", () => {
  beforeEach(() => { session.user = null; session.role = "ADMIN"; rpcMock.mockReset(); rpcMock.mockResolvedValue({ data: { created: true, application: { id: "a1" } }, error: null }); leadRow.data = { full_name: "Asha Verma", mobile: "+919876543210", programme: "B.Tech", is_synthetic: false }; });
  it("signed-out callers get 401 and never reach the database", async () => { expect((await call({ method: "ONLINE", student })).status).toBe(401); expect(rpcMock).not.toHaveBeenCalled(); });
  it("rejects a missing method, a bad lead id, a short name and a short mobile before any RPC", async () => {
    session.user = { id: "u1" };
    for (const b of [{}, { lead_id: "nope", method: "ONLINE" }, { method: "ONLINE", student: { full_name: "A", mobile: "9876543210" } }, { method: "ONLINE", student: { full_name: "Priya", mobile: "123" } }, { method: "PAPER", student }]) expect((await call(b)).status, JSON.stringify(b)).toBeGreaterThanOrEqual(400);
    expect(rpcMock).not.toHaveBeenCalled();
  });
  it("existing student: reads the lead (RLS) and creates through crm_application_create with the CRM prefill", async () => {
    session.user = { id: "u1" }; const r = await call({ lead_id: LEAD, method: "ONLINE" }); expect(r.status).toBe(200);
    expect(rpcMock).toHaveBeenCalledWith("crm_application_create", expect.objectContaining({ p_lead: LEAD, p_method: "ONLINE", p_data: expect.objectContaining({ full_name: "Asha Verma" }) }));
  });
  it("existing student the caller cannot see → 404, no RPC", async () => { session.user = { id: "u1" }; leadRow.data = null; expect((await call({ lead_id: LEAD, method: "ONLINE" })).status).toBe(404); expect(rpcMock).not.toHaveBeenCalled(); });
  it("new student: one call to crm_application_start_new; unknown form keys are dropped; the mobile is normalised", async () => {
    session.user = { id: "u1" }; await call({ method: "ONLINE", student, data: { programme_applied: "B.Tech", evil_key: "x" }, assign_to: ANA, auto: false });
    const args = rpcMock.mock.calls.find((c) => c[0] === "crm_application_start_new")![1];
    expect(args).toMatchObject({ p_method: "ONLINE", p_assign_to: ANA, p_auto: false }); expect(args.p_data).toMatchObject({ programme_applied: "B.Tech", full_name: "Priya Nair", mobile: "9876543210" }); expect(args.p_data.evil_key).toBeUndefined();
  });
  it("a counsellor cannot choose the counsellor or mark a student as test data", async () => {
    session.user = { id: "c1" }; session.role = "COUNSELLOR";
    expect((await call({ method: "ONLINE", student, assign_to: ANA })).status).toBe(403); expect((await call({ method: "ONLINE", student, auto: true })).status).toBe(403); expect(rpcMock).not.toHaveBeenCalled();
    await call({ method: "OFFLINE", student: { ...student, is_synthetic: true } });
    const args = rpcMock.mock.calls.find((c) => c[0] === "crm_application_start_new")![1]; expect(args.p_student.is_synthetic).toBe(false); expect(args.p_assign_to).toBeNull(); expect(args.p_auto).toBe(false);
  });
  it("a duplicate result is passed through unchanged (nothing created)", async () => {
    session.user = { id: "u1" }; rpcMock.mockResolvedValue({ data: { created: false, duplicate: true, matches: [{ id: LEAD }] }, error: null });
    const r = await call({ method: "ONLINE", student }); const j = await r.json(); expect(j.data).toMatchObject({ duplicate: true, created: false });
  });
});
