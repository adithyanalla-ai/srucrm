import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const SECRET = "s3cr3t-" + "x".repeat(40);
const state = { claims: [] as any[][], ingest: vi.fn(), finish: vi.fn(), rpc: vi.fn(), logs: [] as string[] };

vi.mock("@/lib/supabase/admin", () => ({
  hasServiceRole: () => true,
  supabaseAdmin: () => ({
    rpc: async (fn: string, args: unknown) => { state.rpc(fn, args); return { data: fn === "crm_claim_failed_webhooks" ? (state.claims.shift() ?? []) : { upcoming_notified: 0 }, error: null }; },
    from: () => ({ insert: () => ({ select: () => ({ single: async () => ({ data: { id: 1 } }) }) }), update: () => ({ eq: async () => ({}) }) }),
  }),
}));
vi.mock("@/lib/server/ingest", async (orig) => ({ ...(await orig<any>()), ingestLead: async (p: unknown) => { state.ingest(p); return { lead_id: "lead-1" }; } }));
vi.mock("@/lib/server/webhooks", async (orig) => ({ ...(await orig<any>()), finishEvent: async (...a: unknown[]) => state.finish(...a), markConnected: async () => {} }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) }));

const req = (path: string, headers: Record<string, string> = {}, method = "POST") => new NextRequest(`http://localhost${path}`, { method, headers });
const bearer = (s: string) => ({ authorization: `Bearer ${s}` });
const websiteEvent = { id: "ev-1", provider: "WEBSITE", attempts: 1, payload: { submission_id: "sub-abcdef12", enquiry_type: "admission_enquiry", student_name: "Anita Verma", mobile_number: "+919876543210", email: "", state: "Chhattisgarh", city_or_district: "Raipur", qualification: "12th", interested_program: "B.Tech", admission_year: "2027", consent: true, consent_text_version: "v2" } };

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  state.claims = []; state.ingest.mockReset(); state.finish.mockReset(); state.rpc.mockReset(); state.logs = [];
  vi.spyOn(console, "warn").mockImplementation((m: unknown) => { state.logs.push(String(m)); });
});

describe("checkCronAuth", async () => {
  const { checkCronAuth, normalizeSecret } = await import("@/lib/server/cron-auth");
  it("accepts the exact Bearer secret", () => expect(checkCronAuth(`Bearer ${SECRET}`, SECRET)).toEqual({ ok: true }));
  it("tolerates a trailing newline / spaces / wrapping quotes on EITHER side (the usual copy-paste defects)", () => {
    expect(checkCronAuth(`Bearer ${SECRET}\n`, SECRET).ok).toBe(true);
    expect(checkCronAuth(`Bearer ${SECRET}`, `${SECRET}\n`).ok).toBe(true);
    expect(checkCronAuth(`Bearer ${SECRET}`, ` ${SECRET} `).ok).toBe(true);
    expect(checkCronAuth(`Bearer ${SECRET}`, `"${SECRET}"`).ok).toBe(true);
    expect(checkCronAuth(`Bearer "${SECRET}"`, SECRET).ok).toBe(true);
    expect(checkCronAuth(`bearer   ${SECRET}`, SECRET).ok).toBe(true);
  });
  it("categorises failures without leaking secrets", () => {
    expect(checkCronAuth(`Bearer wrong`, SECRET)).toMatchObject({ ok: false, status: 401, reason: "secret_mismatch" });
    expect(checkCronAuth(`Bearer ${SECRET}x`, SECRET)).toMatchObject({ status: 401, reason: "secret_mismatch" });
    expect(checkCronAuth(null, SECRET)).toMatchObject({ status: 401, reason: "missing_header" });
    expect(checkCronAuth(`Basic ${SECRET}`, SECRET)).toMatchObject({ status: 401, reason: "malformed_header" });
    expect(checkCronAuth(SECRET, SECRET)).toMatchObject({ status: 401, reason: "malformed_header" });
    expect(checkCronAuth(`Bearer ${SECRET}`, undefined)).toMatchObject({ status: 503, reason: "not_configured" });
    expect(checkCronAuth(`Bearer ${SECRET}`, "   ")).toMatchObject({ status: 503, reason: "not_configured" });
    expect(checkCronAuth("Bearer ", SECRET).ok).toBe(false);
    expect(JSON.stringify(checkCronAuth(`Bearer wrong`, SECRET))).not.toContain(SECRET);
  });
  it("normalizeSecret keeps inner characters intact", () => expect(normalizeSecret(`  "a b'c"  `)).toBe("a b'c"));
});

describe("/api/cron/webhook-retries", async () => {
  const route = await import("@/app/api/cron/webhook-retries/route");
  it("correct Bearer secret → 200 (POST, as pg_net sends, and GET)", async () => {
    for (const [fn, method] of [[route.POST, "POST"], [route.GET, "GET"]] as const) {
      const res = await fn(req("/api/cron/webhook-retries", bearer(SECRET), method));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ ok: true, retried: 0 });
    }
  });
  it("wrong secret → 401 with a category, never the secret; nothing is processed", async () => {
    const res = await route.POST(req("/api/cron/webhook-retries", bearer("nope")));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, reason: "secret_mismatch" });
    expect(state.rpc).not.toHaveBeenCalled();
    const logged = state.logs.join("\n");
    expect(logged).toContain("cron_auth_failed"); expect(logged).toContain("secret_mismatch");
    expect(logged).not.toContain(SECRET); expect(logged).not.toContain("nope"); expect(logged.toLowerCase()).not.toContain("bearer");
  });
  it("missing header → 401 missing_header; missing server secret → 503 not_configured", async () => {
    expect(await (await route.POST(req("/api/cron/webhook-retries"))).json()).toEqual({ ok: false, reason: "missing_header" });
    delete process.env.CRON_SECRET;
    const res = await route.POST(req("/api/cron/webhook-retries", bearer(SECRET)));
    expect(res.status).toBe(503); expect(await res.json()).toEqual({ ok: false, reason: "not_configured" });
  });
  it("is idempotent: an event is processed once; a second (overlapping) run claims nothing and creates no duplicate lead", async () => {
    state.claims = [[websiteEvent], []];
    const a = await (await route.POST(req("/api/cron/webhook-retries", bearer(SECRET)))).json();
    const b = await (await route.POST(req("/api/cron/webhook-retries", bearer(SECRET)))).json();
    expect(a).toMatchObject({ retried: 1, recovered: 1, failed: 0 });
    expect(b).toMatchObject({ retried: 0, recovered: 0 });
    expect(state.ingest).toHaveBeenCalledTimes(1);
    expect(state.finish).toHaveBeenCalledTimes(1);
    expect(state.finish.mock.calls[0][2]).toMatchObject({ ok: true, leadId: "lead-1" });
  });
  it("a failing event is recorded as failed (attempt counter preserved for the retry limit), not thrown", async () => {
    state.claims = [[{ ...websiteEvent, payload: { not: "valid" } }]];
    const out = await (await route.POST(req("/api/cron/webhook-retries", bearer(SECRET)))).json();
    expect(out).toMatchObject({ retried: 1, recovered: 0, failed: 1 });
    expect(state.finish.mock.calls[0][2]).toMatchObject({ ok: false, attempts: 1 });
    expect(state.ingest).not.toHaveBeenCalled();
  });
});

describe("/api/cron/reminders", async () => {
  const route = await import("@/app/api/cron/reminders/route");
  it("200 with the right secret on GET and POST; 401 otherwise", async () => {
    expect((await route.GET(req("/api/cron/reminders", bearer(SECRET), "GET"))).status).toBe(200);
    expect((await route.POST(req("/api/cron/reminders", bearer(SECRET)))).status).toBe(200);
    expect((await route.POST(req("/api/cron/reminders", bearer("bad")))).status).toBe(401);
  });
});

describe("middleware", async () => {
  const { updateSession } = await import("@/lib/supabase/middleware");
  beforeEach(() => { process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co"; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon"; });
  it("lets scheduled /api/cron requests through without a user session, preserving the Authorization header", async () => {
    const r = req("/api/cron/webhook-retries", bearer(SECRET));
    const res = await updateSession(r);
    expect(res.status).toBe(200); expect(res.headers.get("location")).toBeNull();
    expect(r.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
  });
  it("still redirects unauthenticated users away from private pages and APIs (cron is the only public job path)", async () => {
    expect((await updateSession(req("/admin/dashboard", {}, "GET"))).headers.get("location")).toContain("/login");
    expect((await updateSession(req("/api/export/leads", {}, "GET"))).headers.get("location")).toContain("/login");
  });
});
