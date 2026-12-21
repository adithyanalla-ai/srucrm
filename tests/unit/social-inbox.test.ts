import crypto from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** Mocked Meta events and a mocked database: nothing here talks to Meta or to a real Supabase project. */
const session = { user: null as null | { id: string }, role: "COUNSELLOR" as string };
const adminRpc = vi.fn(); const userRpc = vi.fn(); const convRow = { data: null as any };
const events = new Map<string, { id: string; status: string; attempts: number; payload: unknown }>();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: async () => ({
    auth: { getUser: async () => ({ data: { user: session.user } }) },
    from: (t: string) => t === "user_profiles"
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: session.user ? { id: session.user.id, role: session.role, is_active: true, full_name: "T" } : null }) }) }) }
      : { select: () => ({ eq: () => ({ maybeSingle: async () => convRow }) }) },
    rpc: userRpc,
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({ hasServiceRole: () => true, supabaseAdmin: () => ({ rpc: adminRpc, from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }), update: () => ({ eq: () => ({ eq: async () => ({}), neq: async () => ({}), in: async () => ({}) }), in: () => ({ eq: async () => ({}) }) }) }) }) }));
const finish = vi.fn(); const connected = vi.fn(); const notice = vi.fn();
vi.mock("@/lib/server/webhooks", async (orig) => ({
  ...(await orig<typeof import("@/lib/server/webhooks")>()),
  recordEvent: async (_p: string, id: string, _t: string, payload: unknown) => { const ex = events.get(id); if (ex) return { id: ex.id, replay: ex.status === "PROCESSED", attempts: ex.attempts }; events.set(id, { id: `ev-${events.size}`, status: "RECEIVED", attempts: 0, payload }); return { id: events.get(id)!.id, replay: false, attempts: 0 }; },
  finishEvent: (id: string, p: string, o: any) => { finish(id, p, o); for (const e of events.values()) if (e.id === id) e.status = o.ok ? "PROCESSED" : "FAILED"; },
  markConnected: connected, integrationNotice: notice,
}));

const SECRET = "app-secret-for-tests", PAGE = "page-1", IG = "ig-1";
const sign = (raw: string) => "sha256=" + crypto.createHmac("sha256", SECRET).update(raw).digest("hex");
const igMsg = (mid: string, over: any = {}) => ({ object: "instagram", entry: [{ id: IG, time: 1_700_000_000_000, messaging: [{ sender: { id: "igsid-9" }, recipient: { id: IG }, timestamp: 1_700_000_000_000, message: { mid, text: "Hi, B.Tech fees?", ...over } }] }] });
const fbMsg = (mid: string) => ({ object: "page", entry: [{ id: PAGE, time: 1_700_000_000_000, messaging: [{ sender: { id: "psid-9" }, recipient: { id: PAGE }, timestamp: 1_700_000_000_000, message: { mid, text: "Hello" } }] }] });
const post = async (body: unknown, sig?: string | null) => { const raw = typeof body === "string" ? body : JSON.stringify(body); const route = await import("@/app/api/webhooks/meta-messaging/route"); return route.POST(new NextRequest("http://localhost/api/webhooks/meta-messaging", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig === undefined ? sign(raw) : sig ?? "" } }) as never); };
const setEnv = () => Object.assign(process.env, { META_APP_SECRET: SECRET, META_MESSAGING_VERIFY_TOKEN: "vt", META_MESSAGING_PAGE_ID: PAGE, META_INSTAGRAM_ACCOUNT_ID: IG, META_MESSAGING_PAGE_ACCESS_TOKEN: "tok-secret-value", META_MESSAGING_SEND_ENABLED: "true" });
beforeEach(() => { setEnv(); delete process.env.META_HUMAN_AGENT_ENABLED; events.clear(); finish.mockReset(); connected.mockReset(); notice.mockReset(); adminRpc.mockReset(); userRpc.mockReset(); session.user = null; session.role = "COUNSELLOR"; convRow.data = null;
  adminRpc.mockImplementation(async (fn: string) => fn === "crm_social_ingest" ? { data: { duplicate: false, conversation_id: "c1", new_conversation: false }, error: null } : { data: "acc-1", error: null }); vi.stubGlobal("fetch", vi.fn()); });

describe("event extraction", () => {
  it("normalises Instagram and Messenger messages, echoes, receipts and ignores unsupported events", async () => {
    const { extractSocialEvents, eventKey } = await import("@/lib/server/social");
    const [a] = extractSocialEvents(igMsg("m1")); expect(a).toMatchObject({ type: "message", platform: "INSTAGRAM", account: IG, participant: "igsid-9", direction: "INBOUND", mid: "m1", text: "Hi, B.Tech fees?" }); expect(eventKey(a)).toBe("m1");
    const [f] = extractSocialEvents(fbMsg("m2")); expect(f).toMatchObject({ platform: "FACEBOOK", account: PAGE, participant: "psid-9" });
    const echo = extractSocialEvents({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: PAGE }, recipient: { id: "psid-9" }, timestamp: 1_700_000_000_000, message: { mid: "m3", text: "reply", is_echo: true } }] }] })[0];
    expect(echo).toMatchObject({ direction: "OUTBOUND", is_echo: true, participant: "psid-9" });
    const att = extractSocialEvents(igMsg("m4", { text: undefined, attachments: [{ type: "image", payload: { url: "https://scontent.cdninstagram.com/a.jpg" } }] }))[0] as any; expect(att).toMatchObject({ kind: "image", text: null }); expect(att.attachments[0].url).toMatch(/^https:/);
    const rc = extractSocialEvents({ object: "page", entry: [{ id: PAGE, messaging: [{ sender: { id: "psid-9" }, recipient: { id: PAGE }, delivery: { mids: ["m3"], watermark: 1_700_000_000_000 } }, { sender: { id: "psid-9" }, recipient: { id: PAGE }, read: { watermark: 1_700_000_000_500 } }, { sender: { id: "psid-9" }, recipient: { id: PAGE }, postback: { payload: "x" } }] }] });
    expect(rc.map((e) => e.type === "receipt" && e.receipt)).toEqual(["delivery", "read"]);
    expect(extractSocialEvents({ object: "whatsapp_business_account", entry: [] })).toEqual([]); expect(extractSocialEvents(null)).toEqual([]);
  });
});

describe("webhook route", () => {
  it("answers the verification handshake only with the right token", async () => {
    const { GET } = await import("@/app/api/webhooks/meta-messaging/route");
    const url = (t: string) => new NextRequest(`http://localhost/x?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=abc123`);
    const ok = GET(url("vt")); expect(ok.status).toBe(200); expect(await ok.text()).toBe("abc123"); expect(GET(url("wrong")).status).toBe(403);
    delete process.env.META_MESSAGING_VERIFY_TOKEN; delete process.env.META_VERIFY_TOKEN; expect(GET(url("")).status).toBe(403);
    process.env.META_VERIFY_TOKEN = "legacy"; expect(GET(url("legacy")).status).toBe(200);        // falls back to the Lead Ads token
  });
  it("rejects a missing / wrong signature and unreadable bodies before storing anything", async () => {
    expect((await post(igMsg("s1"), null)).status).toBe(401); expect((await post(igMsg("s1"), "sha256=deadbeef")).status).toBe(401);
    expect((await post("{not json", undefined)).status).toBe(400); expect(events.size).toBe(0); expect(adminRpc).not.toHaveBeenCalled();
    delete process.env.META_APP_SECRET; expect((await post(igMsg("s2"))).status).toBe(503);
  });
  it("stores, ingests and acknowledges a signed Instagram message and a signed Messenger message", async () => {
    const r = await post(igMsg("ig-mid-1")); expect(r.status).toBe(200); expect((await r.json()).results[0].status).toBe("processed");
    expect(adminRpc).toHaveBeenCalledWith("crm_social_ingest", { p: expect.objectContaining({ platform: "INSTAGRAM", account_external_id: IG, participant_id: "igsid-9", message_id: "ig-mid-1", direction: "INBOUND", body: "Hi, B.Tech fees?" }) });
    expect(finish).toHaveBeenCalledWith(expect.any(String), "META_INSTAGRAM", { ok: true, ignored: undefined }); expect(connected).toHaveBeenCalledWith("META_INSTAGRAM");
    await post(fbMsg("fb-mid-1")); expect(adminRpc).toHaveBeenCalledWith("crm_social_ingest", { p: expect.objectContaining({ platform: "FACEBOOK", participant_id: "psid-9" }) }); expect(connected).toHaveBeenCalledWith("META_FACEBOOK");
  });
  it("a message does not create a lead: only the conversation function is called", async () => {
    await post(igMsg("nolead-1")); expect(adminRpc.mock.calls.map((c) => c[0]).filter((n) => /lead|ingest_/i.test(n) && n !== "crm_social_ingest")).toEqual([]);
  });
  it("a repeated webhook delivery of a processed message is acknowledged without processing again", async () => {
    await post(igMsg("dup-1")); adminRpc.mockClear(); const r = await post(igMsg("dup-1")); expect(r.status).toBe(200); expect((await r.json()).results[0].status).toBe("replay"); expect(adminRpc).not.toHaveBeenCalled();
  });
  it("several messages in one delivery are all stored; an unknown (unauthorised) account is ignored, not stored as a conversation", async () => {
    const two = igMsg("multi-1"); two.entry[0].messaging.push({ sender: { id: "igsid-9" }, recipient: { id: IG }, timestamp: 1_700_000_001_000, message: { mid: "multi-2", text: "second" } } as never);
    expect(((await (await post(two)).json()).results as unknown[]).length).toBe(2);
    adminRpc.mockClear(); adminRpc.mockImplementation(async (fn: string) => fn === "crm_social_ingest" ? { data: null, error: { code: "P0001", message: "This account is not an authorised SRU messaging account" } } : { data: "a", error: null });
    const other = igMsg("x-1"); other.entry[0].id = "someone-else"; (other.entry[0].messaging[0].recipient as any).id = "someone-else";
    const r = await post(other); expect((await r.json()).results[0].status).toBe("ignored"); expect(adminRpc).not.toHaveBeenCalledWith("crm_social_ingest", expect.anything());
  });
  it("a processing failure is kept FAILED for the recovery job but Meta still gets a 200", async () => {
    adminRpc.mockImplementation(async (fn: string) => fn === "crm_social_ingest" ? { data: null, error: { code: "57014", message: "statement timeout" } } : { data: "a", error: null });
    const r = await post(igMsg("fail-1")); expect(r.status).toBe(200); expect((await r.json()).results[0].status).toBe("queued_for_retry");
    expect(finish).toHaveBeenCalledWith(expect.any(String), "META_INSTAGRAM", expect.objectContaining({ ok: false, attempts: 0 })); expect(events.get("fail-1")!.status).toBe("FAILED");
  });
  it("the stored payload never contains the access token or app secret", async () => {
    await post(igMsg("secret-1")); expect(JSON.stringify([...events.values()])).not.toMatch(/tok-secret-value|app-secret-for-tests/);
  });
});

describe("reply rules", () => {
  it("allows a reply only inside the window, never for test data, and only when sending is enabled", async () => {
    const { replyAllowance, WINDOW_MS } = await import("@/lib/server/social"); const now = Date.now(); const recent = new Date(now - 3_600_000).toISOString(), old = new Date(now - WINDOW_MS - 60_000).toISOString();
    expect(replyAllowance({ is_test: false, last_inbound_at: recent }, now)).toMatchObject({ ok: true, tag: "RESPONSE" });
    expect(replyAllowance({ is_test: false, last_inbound_at: old }, now)).toMatchObject({ ok: false, reason: "window_closed" });
    expect(replyAllowance({ is_test: false, last_inbound_at: null }, now)).toMatchObject({ ok: false, reason: "window_closed" });
    expect(replyAllowance({ is_test: true, last_inbound_at: recent }, now)).toMatchObject({ ok: false, reason: "test" });
    process.env.META_HUMAN_AGENT_ENABLED = "true"; expect(replyAllowance({ is_test: false, last_inbound_at: old }, now)).toMatchObject({ ok: true, tag: "HUMAN_AGENT" });
    process.env.META_MESSAGING_SEND_ENABLED = "false"; expect(replyAllowance({ is_test: false, last_inbound_at: recent }, now)).toMatchObject({ ok: false, reason: "send_disabled" });
    process.env.META_MESSAGING_SEND_ENABLED = "true"; delete process.env.META_MESSAGING_PAGE_ACCESS_TOKEN; expect(replyAllowance({ is_test: false, last_inbound_at: recent }, now)).toMatchObject({ ok: false, reason: "not_configured" });
  });
});

describe("send route", () => {
  const CID = "11111111-1111-4111-8111-111111111111";
  const send = async (b: unknown) => (await import("@/app/api/social/send/route")).POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(b) }) as never, { params: Promise.resolve({}) });
  const open = (over: any = {}) => { convRow.data = { id: CID, platform: "INSTAGRAM", participant_id: "igsid-9", is_test: false, last_inbound_at: new Date(Date.now() - 600_000).toISOString(), assigned_to: "c1", ...over }; };
  it("needs sign-in and a valid body", async () => { expect((await send({ conversation_id: CID, text: "hi" })).status).toBe(401); session.user = { id: "c1" }; expect((await send({ conversation_id: "x", text: "" })).status).toBe(422); });
  it("a counsellor cannot reply to a conversation that is not theirs (even if it was somehow readable)", async () => { session.user = { id: "c1" }; open({ assigned_to: "someone-else" }); expect((await send({ conversation_id: CID, text: "hi" })).status).toBe(403); expect(vi.mocked(fetch)).not.toHaveBeenCalled(); });
  it("refuses with a clear message when sending is off, the window is closed, or the conversation is a test", async () => {
    session.user = { id: "c1" }; open();
    process.env.META_MESSAGING_SEND_ENABLED = "false"; let r = await send({ conversation_id: CID, text: "hi" }); expect(r.status).toBe(503); expect((await r.json()).code).toBe("send_disabled");
    process.env.META_MESSAGING_SEND_ENABLED = "true"; open({ last_inbound_at: new Date(Date.now() - 30 * 3_600_000).toISOString() }); r = await send({ conversation_id: CID, text: "hi" }); expect(r.status).toBe(422); expect((await r.json()).code).toBe("window_closed");
    open({ is_test: true }); r = await send({ conversation_id: CID, text: "hi" }); expect(r.status).toBe(422); expect((await r.json()).code).toBe("test"); expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
  it("sends through the Meta Send API with the Page token in a header (never the URL) and records the message", async () => {
    session.user = { id: "c1" }; open(); vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ recipient_id: "igsid-9", message_id: "mid.out1" }), { status: 200 }));
    const r = await send({ conversation_id: CID, text: "Namaste" }); expect(r.status).toBe(200);
    const [url, init] = vi.mocked(fetch).mock.calls[0] as [URL, RequestInit]; expect(String(url)).toContain(`/${PAGE}/messages`); expect(String(url)).not.toContain("tok-secret-value"); expect((init.headers as any).Authorization).toBe("Bearer tok-secret-value");
    expect(JSON.parse(init.body as string)).toMatchObject({ recipient: { id: "igsid-9" }, message: { text: "Namaste" }, messaging_type: "RESPONSE" });
    expect(adminRpc).toHaveBeenCalledWith("crm_social_record_outbound", { p: expect.objectContaining({ conversation_id: CID, sender: "c1", message_id: "mid.out1", status: "SENT", body: "Namaste" }) });
  });
  it("records a failed send (sanitised) and flags an expired token for administrators", async () => {
    session.user = { id: "c1" }; open(); vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: { code: 190, message: "Error validating access token: Session has expired. tok-secret-value", error_subcode: 463 } }), { status: 400 }));
    const r = await send({ conversation_id: CID, text: "hi" }); expect(r.status).toBe(502); const j = await r.json(); expect(JSON.stringify(j)).not.toContain("tok-secret-value"); expect(j.message).toMatch(/expired/i);
    expect(adminRpc).toHaveBeenCalledWith("crm_social_record_outbound", { p: expect.objectContaining({ status: "FAILED", message_id: null }) }); expect(notice).toHaveBeenCalledWith("META_INSTAGRAM", "PERMISSION_REQUIRED", expect.stringMatching(/expired/i));
  });
  it("describes Meta rate limiting without exposing the raw error", async () => {
    session.user = { id: "c1" }; open(); vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: { code: 613, message: "Calls to this api have exceeded the rate limit" } }), { status: 429 }));
    const j = await (await send({ conversation_id: CID, text: "hi" })).json(); expect(j.message).toMatch(/rate-limiting/i);
  });
});

describe("staff action route", () => {
  const CID = "22222222-2222-4222-8222-222222222222", UID = "33333333-3333-4333-8333-333333333333";
  const act = async (b: unknown) => (await import("@/app/api/social/action/route")).POST(new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify(b) }) as never, { params: Promise.resolve({}) });
  it("requires sign-in, validates the shape and forwards to the permission-checked database functions as the caller", async () => {
    expect((await act({ action: "mark_read", conversation_id: CID })).status).toBe(401); session.user = { id: "a1" }; userRpc.mockResolvedValue({ data: { ok: true }, error: null });
    expect((await act({ action: "set_status", conversation_id: CID, status: "CONVERTED_TO_LEAD" })).status).toBe(422);        // not settable by hand
    expect((await act({ action: "bogus" })).status).toBe(422); expect((await act({ action: "update_contact", conversation_id: CID, contact: { role: "ADMIN" } })).status).toBe(422);
    expect((await act({ action: "assign", conversation_id: CID, counsellor_id: UID })).status).toBe(200); expect(userRpc).toHaveBeenCalledWith("crm_social_assign", { p_conv: CID, p_counsellor: UID });
    expect((await act({ action: "convert", conversation_id: CID, details: { full_name: "A B", mobile: "9876543210" } })).status).toBe(200); expect(userRpc).toHaveBeenCalledWith("crm_social_convert_to_lead", { p_conv: CID, p_details: { full_name: "A B", mobile: "9876543210" }, p_assign_to: null });
    expect(adminRpc).not.toHaveBeenCalled();                                                                                    // never the service role
  });
  it("a database refusal (e.g. a counsellor trying to assign) comes back as an error, not a success", async () => {
    session.user = { id: "c1" }; userRpc.mockResolvedValue({ data: null, error: { code: "42501", message: "Only an administrator can do this" } });
    const r = await act({ action: "assign", conversation_id: CID, counsellor_id: UID }); expect(r.status).toBeGreaterThanOrEqual(400); expect((await r.json()).ok).toBe(false);
  });
});

describe("attachments and recovery", () => {
  it("only Meta media hosts are served", async () => {
    const { attachmentHostOk } = await import("@/lib/server/social");
    expect(attachmentHostOk("https://scontent-bom1-1.xx.fbcdn.net/v/a.jpg")).toBe(true); expect(attachmentHostOk("https://scontent.cdninstagram.com/a.jpg")).toBe(true); expect(attachmentHostOk("https://lookaside.fbsbx.com/ig_messaging_cdn/x")).toBe(true);
    for (const bad of ["http://scontent.cdninstagram.com/a.jpg", "https://evil.example.com/a.jpg", "https://fbcdn.net.evil.com/a", "https://169.254.169.254/latest", "not a url"]) expect(attachmentHostOk(bad)).toBe(false);
  });
  it("the recovery job replays a failed Instagram event from its stored, normalised payload", async () => {
    const { extractSocialEvents } = await import("@/lib/server/social"); const ev = extractSocialEvents(igMsg("retry-1"))[0];
    adminRpc.mockImplementation(async (fn: string, args?: any) => fn === "crm_claim_failed_webhooks" ? { data: [{ id: "ev-r", provider: "META_INSTAGRAM", payload: ev, attempts: 2 }], error: null } : fn === "crm_social_ingest" ? { data: { duplicate: false, conversation_id: "c1" }, error: null } : { data: "a", error: null });
    const { retryFailedWebhooks } = await import("@/lib/server/retries"); const out = await retryFailedWebhooks();
    expect(out).toMatchObject({ retried: 1, recovered: 1, failed: 0 }); expect(adminRpc).toHaveBeenCalledWith("crm_social_ingest", { p: expect.objectContaining({ message_id: "retry-1", platform: "INSTAGRAM" }) }); expect(finish).toHaveBeenCalledWith("ev-r", "META_INSTAGRAM", { ok: true, leadId: null });
  });
  it("a still-failing event stays FAILED with its attempt count", async () => {
    const { extractSocialEvents } = await import("@/lib/server/social"); const ev = extractSocialEvents(fbMsg("retry-2"))[0];
    adminRpc.mockImplementation(async (fn: string) => fn === "crm_claim_failed_webhooks" ? { data: [{ id: "ev-s", provider: "META_FACEBOOK", payload: ev, attempts: 3 }], error: null } : fn === "crm_social_ingest" ? { data: null, error: { code: "57014", message: "timeout" } } : { data: "a", error: null });
    const { retryFailedWebhooks } = await import("@/lib/server/retries"); expect(await retryFailedWebhooks()).toMatchObject({ retried: 1, recovered: 0, failed: 1 }); expect(finish).toHaveBeenCalledWith("ev-s", "META_FACEBOOK", expect.objectContaining({ ok: false, attempts: 3 }));
  });
});
