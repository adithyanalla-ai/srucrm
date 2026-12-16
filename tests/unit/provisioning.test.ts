import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type R = { error?: any; data?: any };
const S = {
  profileRole: "ADMIN", authedUser: true,
  createUser: vi.fn<(...a: any[]) => Promise<R>>(), invite: vi.fn<(...a: any[]) => Promise<R>>(), deleteUser: vi.fn<(...a: any[]) => Promise<R>>(), getUserById: vi.fn<(...a: any[]) => Promise<R>>(),
  profileInsert: vi.fn<(...a: any[]) => Promise<R>>(), auditInsert: vi.fn<(...a: any[]) => Promise<R>>(), profileSelect: vi.fn<(...a: any[]) => Promise<R>>(), orphan: vi.fn<(...a: any[]) => Promise<R>>(),
  logs: [] as string[],
};
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: S.authedUser ? { id: "admin-1" } : null } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "admin-1", role: S.profileRole, is_active: true, full_name: "A", email: "a@x", phone: null, is_available: true, daily_capacity: 50 } }) }) }) }),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  hasServiceRole: () => true,
  supabaseAdmin: () => ({
    auth: { admin: { createUser: S.createUser, inviteUserByEmail: S.invite, deleteUser: S.deleteUser, getUserById: S.getUserById } },
    rpc: S.orphan,
    from: (t: string) => t === "audit_logs" ? { insert: S.auditInsert } : { insert: S.profileInsert, select: () => ({ eq: () => ({ maybeSingle: S.profileSelect }) }) },
  }),
}));

const PASSWORD = "Temp-Pass-12345";
const post = (b: unknown) => new NextRequest("http://localhost/api/admin/counsellors", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json" } });
const base = { full_name: "Adithya", email: "Adithya@Example.com", daily_capacity: 50 };
const ok = (id = "new-1") => ({ error: null, data: { user: { id } } });

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_" + "a".repeat(30);
  Object.assign(S, { profileRole: "ADMIN", authedUser: true, logs: [] });
  for (const f of [S.createUser, S.invite, S.deleteUser, S.getUserById, S.profileInsert, S.auditInsert, S.profileSelect, S.orphan]) f.mockReset();
  S.createUser.mockResolvedValue(ok()); S.invite.mockResolvedValue(ok()); S.deleteUser.mockResolvedValue({ error: null }); S.getUserById.mockResolvedValue({ error: { status: 404, code: "user_not_found", message: "User not found" }, data: { user: null } });
  S.profileInsert.mockResolvedValue({ error: null }); S.auditInsert.mockResolvedValue({ error: null }); S.profileSelect.mockResolvedValue({ data: null }); S.orphan.mockResolvedValue({ data: null, error: null });
  const sink = (m: unknown) => { S.logs.push(String(m)); };
  vi.spyOn(console, "info").mockImplementation(sink); vi.spyOn(console, "error").mockImplementation(sink); vi.spyOn(console, "warn").mockImplementation(sink);
});

describe("POST /api/admin/counsellors", async () => {
  const { POST } = await import("@/app/api/admin/counsellors/route");

  it("temporary-password mode: creates the Auth user (confirmed), exactly one COUNSELLOR profile, audit row; blank mobile stored as null", async () => {
    const res = await POST(post({ ...base, phone: undefined, mode: "password", password: PASSWORD }), { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
    expect(S.createUser).toHaveBeenCalledWith(expect.objectContaining({ email: "adithya@example.com", email_confirm: true }));
    expect(S.profileInsert).toHaveBeenCalledTimes(1);
    expect(S.profileInsert.mock.calls[0][0]).toMatchObject({ id: "new-1", role: "COUNSELLOR", phone: null, daily_capacity: 50, email: "adithya@example.com" });
    expect(S.auditInsert.mock.calls[0][0]).toMatchObject({ action: "COUNSELLOR_CREATED", actor_id: "admin-1" });
    expect(S.deleteUser).not.toHaveBeenCalled();
  });
  it("invitation mode: sends the invite with the reset-password redirect and creates the profile", async () => {
    const res = await POST(post({ ...base, phone: "", mode: "invite" }), { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
    expect(S.invite).toHaveBeenCalledWith("adithya@example.com", expect.objectContaining({ redirectTo: expect.stringContaining("/auth/callback?next=/reset-password") }));
    expect(S.createUser).not.toHaveBeenCalled();
    expect(S.profileInsert.mock.calls[0][0]).toMatchObject({ role: "COUNSELLOR", phone: null });
  });
  it("only an ADMIN may call it; unauthenticated gets 401; invalid input gets 422 before anything is created", async () => {
    S.profileRole = "COUNSELLOR"; expect((await POST(post({ ...base, mode: "invite" }), { params: Promise.resolve({}) })).status).toBe(403);
    S.profileRole = "ADMIN"; S.authedUser = false; expect((await POST(post({ ...base, mode: "invite" }), { params: Promise.resolve({}) })).status).toBe(401);
    S.authedUser = true;
    for (const bad of [{ ...base, mode: "password", password: "short1" }, { ...base, mode: "password", password: "nodigitsatall" }, { ...base, mode: "password" }, { ...base, email: "not-an-email", mode: "invite" }, { ...base, daily_capacity: -1, mode: "invite" }]) {
      expect((await POST(post(bad), { params: Promise.resolve({}) })).status, JSON.stringify(bad)).toBe(422);
    }
    expect(S.createUser).not.toHaveBeenCalled(); expect(S.invite).not.toHaveBeenCalled();
  });
  it("profile insert failure (e.g. permission denied) → Auth user deleted, rollback VERIFIED, honest safe message, no secrets in logs", async () => {
    S.profileInsert.mockResolvedValue({ error: { code: "42501", message: 'permission denied for table user_profiles' } });
    const res = await POST(post({ ...base, mode: "password", password: PASSWORD }), { params: Promise.resolve({}) });
    const j = await res.json();
    expect(res.status).toBe(500); expect(j.code).toBe("provision_permission"); expect(j.message).toMatch(/0010_fix_counsellor_provisioning/); expect(j.message).toMatch(/ref [0-9a-f]{8}/);
    expect(S.deleteUser).toHaveBeenCalledWith("new-1"); expect(S.getUserById).toHaveBeenCalledWith("new-1");
    const log = S.logs.join("\n");
    expect(log).toContain('"stage":"rollback"'); expect(log).toContain('"auth_user_removed":true'); expect(log).toContain('"pg_or_auth_code":"42501"');
    for (const secret of [PASSWORD, process.env.SUPABASE_SERVICE_ROLE_KEY!, "adithya@example.com"]) expect(log).not.toContain(secret);
    expect(log).toContain("sb_secret");   // key KIND only
  });
  it("unverified rollback is reported as partial, never as a clean rollback", async () => {
    S.profileInsert.mockResolvedValue({ error: { code: "42501", message: "permission denied" } });
    S.deleteUser.mockResolvedValue({ error: { status: 500, message: "boom" } });
    S.getUserById.mockResolvedValue({ error: null, data: { user: { id: "new-1" } } });
    const res = await POST(post({ ...base, mode: "invite" }), { params: Promise.resolve({}) });
    expect(res.status).toBe(500); expect((await res.json()).code).toBe("provision_partial");
    expect(S.logs.join("\n")).toContain('"auth_user_removed":false');
  });
  it("duplicate email of a REAL account → 409 and nothing is deleted", async () => {
    S.createUser.mockResolvedValue({ error: { status: 422, code: "email_exists", message: "A user with this email address has already been registered" } });
    const res = await POST(post({ ...base, mode: "password", password: PASSWORD }), { params: Promise.resolve({}) });
    expect(res.status).toBe(409); expect(S.deleteUser).not.toHaveBeenCalled(); expect(S.profileInsert).not.toHaveBeenCalled();
  });
  it("an ORPHAN Auth user from an earlier failed attempt is healed and provisioning then succeeds", async () => {
    S.createUser.mockResolvedValueOnce({ error: { status: 422, code: "email_exists", message: "already registered" } }).mockResolvedValueOnce(ok("fresh-1"));
    S.orphan.mockResolvedValue({ data: "orphan-9", error: null });
    const res = await POST(post({ ...base, mode: "password", password: PASSWORD }), { params: Promise.resolve({}) });
    expect(res.status).toBe(200); expect(S.deleteUser).toHaveBeenCalledWith("orphan-9");
    expect(S.profileInsert.mock.calls[0][0]).toMatchObject({ id: "fresh-1" });
  });
  it("Auth-side failures map to specific safe messages (rate limit, weak password, bad key)", async () => {
    const cases: [any, number, string][] = [
      [{ status: 429, code: "over_email_send_rate_limit", message: "email rate limit exceeded" }, 429, "provision_rate_limit"],
      [{ status: 422, code: "weak_password", message: "Password should be at least 6 characters" }, 422, "provision_weak_password"],
      [{ status: 401, message: "Invalid API key" }, 500, "provision_api_key"],
    ];
    for (const [error, status, code] of cases) {
      S.invite.mockResolvedValueOnce({ error });
      const res = await POST(post({ ...base, mode: "invite" }), { params: Promise.resolve({}) });
      expect(res.status).toBe(status); expect((await res.json()).code).toBe(code);
    }
  });
  it("an audit-log failure does not delete a valid account", async () => {
    S.auditInsert.mockResolvedValue({ error: { code: "42501", message: "permission denied for table audit_logs" } });
    const res = await POST(post({ ...base, mode: "invite" }), { params: Promise.resolve({}) });
    expect(res.status).toBe(200); expect((await res.json()).data.audited).toBe(false); expect(S.deleteUser).not.toHaveBeenCalled();
  });
});

describe("classify / keyKind", async () => {
  const { classify, keyKind } = await import("@/lib/server/provisioning");
  it("classifies by code first", () => {
    expect(classify({ code: "23505", message: "x" })).toBe("duplicate"); expect(classify({ code: "42501", message: "x" })).toBe("permission");
    expect(classify({ message: "fetch failed" })).toBe("network"); expect(classify(null)).toBe("unknown");
  });
  it("recognises the new and legacy key formats without ever returning the key", () => {
    expect(keyKind("sb_secret_abc")).toBe("sb_secret"); expect(keyKind("a.b.c")).toBe("legacy_jwt"); expect(keyKind("sb_publishable_x")).toMatch(/WRONG/); expect(keyKind(undefined)).toBe("missing");
  });
});
