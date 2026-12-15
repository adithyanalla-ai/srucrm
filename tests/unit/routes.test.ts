import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The database layer is replaced; these tests cover the HTTP contract (auth, signatures, idempotency, failure handling).
const state = { seen: new Set<string>(), ingest: vi.fn(), finish: vi.fn(), connected: vi.fn(), failIngest: false };
vi.mock("@/lib/supabase/admin", () => ({ hasServiceRole: () => true, supabaseAdmin: () => ({}) }));
vi.mock("@/lib/server/ingest", async (orig) => ({ ...(await orig<any>()), ingestLead: async (p: unknown) => { state.ingest(p); if (state.failIngest) throw new Error("db down"); return { lead_id: "lead-1", is_new: true }; } }));
vi.mock("@/lib/server/webhooks", async (orig) => ({
  ...(await orig<any>()),
  recordEvent: async (provider: string, id: string) => { const k = `${provider}:${id}`; if (state.seen.has(k)) return { id: k, replay: true, attempts: 0 }; state.seen.add(k); return { id: k, replay: false, attempts: 0 }; },
  finishEvent: async (...a: unknown[]) => state.finish(...a), markConnected: async (...a: unknown[]) => state.connected(...a),
}));
vi.mock("@/lib/server/meta", async (orig) => ({ ...(await orig<any>()), processMetaLead: vi.fn(async () => ({ lead_id: "meta-lead" })) }));

const TOKEN = "t".repeat(32);
const payload = { submission_id: "sub-abcdef12", enquiry_type: "admission_enquiry", student_name: "Anita Verma", mobile_number: "+919876543210", email: "", state: "Chhattisgarh", city_or_district: "Raipur", qualification: "12th", interested_program: "B.Tech", admission_year: "2027", consent: true, consent_text_version: "v2", utm_source: "instagram", utm_medium: "paid_social" };
const post = (url: string, body: unknown, headers: Record<string, string> = {}) => new NextRequest(`http://localhost${url}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}`, ...headers } });
const auth = { authorization: `Bearer ${TOKEN}` };

beforeEach(() => { state.seen.clear(); state.ingest.mockReset(); state.finish.mockReset(); state.connected.mockReset(); state.failIngest = false; process.env.WEBSITE_INGEST_TOKEN = TOKEN; delete process.env.WEBSITE_WEBHOOK_SECRET; process.env.META_APP_SECRET = "meta-secret"; process.env.META_VERIFY_TOKEN = "verify-me"; });

describe("TEST 1/9 — POST /api/leads/website", async () => {
  const { POST } = await import("@/app/api/leads/website/route");
  it("rejects a missing or wrong token without touching the database", async () => {
    expect((await POST(post("/api/leads/website", payload))).status).toBe(401);
    expect((await POST(post("/api/leads/website", payload, { authorization: "Bearer nope" }))).status).toBe(401);
    expect(state.ingest).not.toHaveBeenCalled();
  });
  it("returns 503 (not a fake success) when the token is not configured", async () => { delete process.env.WEBSITE_INGEST_TOKEN; expect((await POST(post("/api/leads/website", payload, auth))).status).toBe(503); });
  it("accepts the landing-page payload, ingests it once and marks the integration connected only after success", async () => {
    const res = await POST(post("/api/leads/website", payload, auth)); const j = await res.json();
    expect(res.status).toBe(200); expect(j).toMatchObject({ ok: true, lead_id: "lead-1" });
    expect(state.ingest).toHaveBeenCalledTimes(1); expect(state.connected).toHaveBeenCalledWith("WEBSITE");
    expect(state.ingest.mock.calls[0][0]).toMatchObject({ channel: "WEBSITE", acquisition_source: "META", external_id: "sub-abcdef12" });   // paid Instagram UTM → Meta attribution
  });
  it("replaying the same submission is acknowledged without a second ingest", async () => {
    await POST(post("/api/leads/website", payload, auth)); const again = await POST(post("/api/leads/website", payload, auth));
    expect((await again.json()).duplicate).toBe(true); expect(state.ingest).toHaveBeenCalledTimes(1);
  });
  it("uses the Idempotency-Key header when the body has no submission id", async () => {
    const { submission_id, ...rest } = payload; void submission_id;
    expect((await POST(post("/api/leads/website", rest, { ...auth, "idempotency-key": "idem-12345678" }))).status).toBe(200);
  });
  it("silently acknowledges honeypot submissions and stores nothing", async () => { const r = await POST(post("/api/leads/website", { ...payload, submission_id: "bot-12345678", _gotcha: "x" }, auth)); expect((await r.json()).ignored).toBe(true); expect(state.ingest).not.toHaveBeenCalled(); });
  it("rejects malformed JSON and empty contact details", async () => {
    expect((await POST(post("/api/leads/website", "{nope", auth))).status).toBe(400);
    expect((await POST(post("/api/leads/website", { submission_id: "sub-00000009", student_name: "", mobile_number: "", email: "" }, auth))).status).toBe(422);
  });
  it("answers 202 and records a retryable failure when the database is down — the landing page never needs to resend", async () => {
    state.failIngest = true; const r = await POST(post("/api/leads/website", { ...payload, submission_id: "sub-fail1234" }, auth));
    expect(r.status).toBe(202); expect(state.finish).toHaveBeenCalledWith(expect.anything(), "WEBSITE", expect.objectContaining({ ok: false, error: "db down" })); expect(state.connected).not.toHaveBeenCalled();
  });
  it("verifies x-sru-signature when both the header and secret exist", async () => {
    process.env.WEBSITE_WEBHOOK_SECRET = "hook"; const raw = JSON.stringify({ ...payload, submission_id: "sub-sig12345" });
    const good = "sha256=" + crypto.createHmac("sha256", "hook").update(raw).digest("hex");
    expect((await POST(post("/api/leads/website", raw, { ...auth, "x-sru-signature": "sha256=00" }))).status).toBe(401);
    expect((await POST(post("/api/leads/website", raw, { ...auth, "x-sru-signature": good }))).status).toBe(200);
  });
});

describe("TEST 9 — Meta webhook", async () => {
  const { GET, POST } = await import("@/app/api/webhooks/meta/route");
  const body = JSON.stringify({ object: "page", entry: [{ id: "page1", changes: [{ field: "leadgen", value: { leadgen_id: "L1", form_id: "F1" } }] }] });
  const sign = (raw: string, secret = "meta-secret") => "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
  it("answers the verification handshake only with the right token", async () => {
    const ok = GET(new NextRequest("http://localhost/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345")); expect(await ok.text()).toBe("12345");
    expect(GET(new NextRequest("http://localhost/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1")).status).toBe(403);
  });
  it("rejects an unsigned or wrongly signed delivery", async () => {
    expect((await POST(post("/api/webhooks/meta", body))).status).toBe(401);
    expect((await POST(post("/api/webhooks/meta", body, { "x-hub-signature-256": sign(body, "wrong") }))).status).toBe(401);
  });
  it("processes a signed delivery once and treats a replay as already handled", async () => {
    const h = { "x-hub-signature-256": sign(body) };
    const first = await (await POST(post("/api/webhooks/meta", body, h))).json(); const second = await (await POST(post("/api/webhooks/meta", body, h))).json();
    expect(first.results[0].status).toBe("processed"); expect(second.results[0].status).toBe("replay");
  });
  it("is Not Configured (503), not a fake success, without the app secret", async () => { delete process.env.META_APP_SECRET; expect((await POST(post("/api/webhooks/meta", body))).status).toBe(503); });
});

describe("cron endpoints", async () => {
  const { POST } = await import("@/app/api/cron/webhook-retries/route");
  const { GET } = await import("@/app/api/cron/reminders/route");
  const call = (h: Record<string, string> = {}) => new NextRequest("http://localhost/api/cron/webhook-retries", { method: "POST", headers: h });
  it("returns 503 when CRON_SECRET is not configured", async () => { delete process.env.CRON_SECRET; expect((await POST(call({ authorization: "Bearer x" }))).status).toBe(503); });
  it("rejects missing or wrong bearer tokens", async () => {
    process.env.CRON_SECRET = "c".repeat(32);
    expect((await POST(call())).status).toBe(401);
    expect((await POST(call({ authorization: "Bearer wrong" }))).status).toBe(401);
    expect((await GET(new NextRequest("http://localhost/api/cron/reminders", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
  });
});
