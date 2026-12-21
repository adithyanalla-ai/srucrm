import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createUser, startDb, type TestDb } from "./harness";

/** 0027 — Instagram / Facebook Social Inbox. Every rule is enforced in SQL; Meta is represented by the parameters the webhook route passes to the service-role functions. */
let db: TestDb, admin: string, ana: string, ben: string, igAcc = "", fbAcc = "", testAcc = "";
const adm = (q: string, p: unknown[] = []) => db.admin.query(q, p).then((r) => r.rows);
const as = (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
const svc = (q: string, p: unknown[] = []) => db.service(async (c) => (await c.query(q, p)).rows);
const fail = (p: Promise<unknown>, re: RegExp) => expect(p).rejects.toThrow(re);
let seq = 0;
const IG = "ig-acct-1", FB = "page-acct-1", TST = "ig-test-acct";
type Ing = { duplicate: boolean; conversation_id?: string; message_id?: string; new_conversation?: boolean };
const ingest = async (o: Record<string, unknown> = {}) => (await svc("select public.crm_social_ingest($1::jsonb) r", [JSON.stringify({ platform: "INSTAGRAM", account_external_id: IG, participant_id: "igsid-1", participant_name: "Ravi", direction: "INBOUND", message_id: `m-${++seq}`, body: "Hi, BTech admission?", kind: "text", ...o })]))[0].r as Ing;
const conv = async (id: string) => (await adm("select * from public.social_conversations where id=$1", [id]))[0];
const mobile = () => `9${String(870000000 + ++seq).padStart(9, "0")}`;
const e164 = (m: string) => `+91${m}`;
const stats = (u: string, scope = "PRODUCTION") => as(u, "select public.crm_social_stats(null,null,$1) r", [scope]).then((r) => r[0].r);
const assign = (u: string, c: string, to: string | null) => as(u, "select public.crm_social_assign($1,$2) r", [c, to]).then((r) => r[0].r);
const convert = (u: string, c: string, d: object = {}, to: string | null = null) => as(u, "select public.crm_social_convert_to_lead($1,$2::jsonb,$3) r", [c, JSON.stringify(d), to]).then((r) => r[0].r);
const outbound = (c: string, o: Record<string, unknown> = {}) => svc("select public.crm_social_record_outbound($1::jsonb) r", [JSON.stringify({ conversation_id: c, sender: ana, body: "Hello!", message_id: `o-${++seq}`, status: "SENT", ...o })]).then((r) => r[0].r);

beforeAll(async () => {
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN");
  ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 50 });
  igAcc = (await svc("select public.crm_social_upsert_account($1::jsonb) id", [JSON.stringify({ platform: "INSTAGRAM", external_id: IG, username: "sruraipurofficial", display_name: "SRU Raipur" })]))[0].id;
  fbAcc = (await svc("select public.crm_social_upsert_account($1::jsonb) id", [JSON.stringify({ platform: "FACEBOOK", external_id: FB, display_name: "SRU Page" })]))[0].id;
  testAcc = (await svc("select public.crm_social_upsert_account($1::jsonb) id", [JSON.stringify({ platform: "INSTAGRAM", external_id: TST })]))[0].id;
  await adm("update public.social_accounts set is_test = true where id=$1", [testAcc]);
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("migration and privileges", () => {
  it("is re-runnable, adds the providers, and seeds 27 templates (9 categories x English, Telugu, Hindi)", async () => {
    await applyMigration(db, "0027");
    expect((await adm("select count(*)::int n from public.integration_settings where provider in ('META_INSTAGRAM','META_FACEBOOK')"))[0].n).toBe(2);
    expect((await adm("select count(*)::int n from public.social_reply_templates"))[0].n).toBe(27);
    expect((await adm("select count(distinct language)::int n from public.social_reply_templates"))[0].n).toBe(3);
    expect((await adm("select count(*)::int n from public.integration_settings where provider='META_LEADS'"))[0].n).toBe(1);        // Lead Ads infrastructure is untouched
  });
  it("webhook-path functions are service-role only; staff functions are authenticated-only; attachments are never client-readable", async () => {
    for (const f of ["crm_social_ingest(jsonb)", "crm_social_record_outbound(jsonb)", "crm_social_receipt(jsonb)", "crm_social_upsert_account(jsonb)", "crm_social_attachment_get(uuid,integer)"]) {
      const r = (await adm("select has_function_privilege('authenticated',$1,'execute') a, has_function_privilege('anon',$1,'execute') n, has_function_privilege('service_role',$1,'execute') s", [`public.${f}`]))[0];
      expect(r, f).toEqual({ a: false, n: false, s: true });
    }
    for (const f of ["crm_social_assign(uuid,uuid)", "crm_social_convert_to_lead(uuid,jsonb,uuid)", "crm_social_stats(timestamptz,timestamptz,text)", "crm_social_template_save(jsonb)"]) {
      const r = (await adm("select has_function_privilege('authenticated',$1,'execute') a, has_function_privilege('anon',$1,'execute') n", [`public.${f}`]))[0];
      expect(r, f).toEqual({ a: true, n: false });
    }
    await fail(as(ana, "select * from public.social_attachments"), /permission denied/);
    await fail(as(ana, "insert into public.social_messages (conversation_id, direction) values (gen_random_uuid(),'INBOUND')"), /permission denied/);
    await fail(as(ana, "select public.crm_social_ingest('{}'::jsonb)"), /permission denied/);
  });
});

describe("incoming messages", () => {
  it("an unknown Instagram sender with no phone number becomes a visible social enquiry (not a lead) and administrators are notified", async () => {
    const leadsBefore = (await adm("select count(*)::int n from public.leads"))[0].n;
    const r = await ingest({ participant_id: "igsid-A", participant_name: "Anil", participant_username: "anil_k", message_id: "m-first" });
    expect(r).toMatchObject({ duplicate: false, new_conversation: true });
    const c = await conv(r.conversation_id!);
    expect(c).toMatchObject({ platform: "INSTAGRAM", status: "NEW_ENQUIRY", unread_count: 1, awaiting_reply: true, lead_id: null, assigned_to: null, participant_name: "Anil", participant_username: "anil_k", contact_mobile: null });
    expect((await adm("select count(*)::int n from public.leads"))[0].n).toBe(leadsBefore);                                         // no lead is created by a message
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='SOCIAL_NEW'", [admin]))[0].n).toBeGreaterThan(0);
    expect((await as(admin, "select * from public.social_conversations where id=$1", [c.id])).length).toBe(1);
  });
  it("a repeated webhook delivery is idempotent; further messages from the same sender append to one conversation", async () => {
    const a = await ingest({ participant_id: "igsid-B", message_id: "dup-1" });
    expect((await ingest({ participant_id: "igsid-B", message_id: "dup-1" })).duplicate).toBe(true);
    await ingest({ participant_id: "igsid-B", message_id: "dup-2", body: "second" }); await ingest({ participant_id: "igsid-B", message_id: "dup-3", body: "third" });
    expect((await adm("select count(*)::int n from public.social_conversations where participant_id='igsid-B'"))[0].n).toBe(1);
    expect((await adm("select count(*)::int n from public.social_messages where conversation_id=$1", [a.conversation_id]))[0].n).toBe(3);
    expect((await conv(a.conversation_id!)).unread_count).toBe(3);
    expect((await conv(a.conversation_id!)).last_message_preview).toBe("third");
  });
  it("a Facebook sender is a separate, platform-scoped conversation even with the same sender id text", async () => {
    const f = await ingest({ platform: "FACEBOOK", account_external_id: FB, participant_id: "igsid-B", message_id: "fb-1" });
    const i = (await adm("select id from public.social_conversations where participant_id='igsid-B' and platform='INSTAGRAM'"))[0].id;
    expect(f.conversation_id).not.toBe(i);
    expect((await conv(f.conversation_id!)).platform).toBe("FACEBOOK");
  });
  it("messages for an account that is not an authorised SRU account are refused", async () => {
    await fail(ingest({ account_external_id: "someone-elses-page", message_id: "x-1" }), /not an authorised/);
    await fail(ingest({ platform: "WHATSAPP", message_id: "x-2" }), /not an authorised/);
    expect((await adm("select count(*)::int n from public.social_messages where external_message_id in ('x-1','x-2')"))[0].n).toBe(0);
  });
  it("attachments keep only metadata in the message; the link is readable by the service role alone", async () => {
    const r = await ingest({ participant_id: "igsid-C", message_id: "att-1", body: null, kind: "image", attachments: [{ kind: "image", url: "https://scontent.cdninstagram.com/x.jpg", mime: "image/jpeg", name: "photo.jpg" }] });
    const m = (await adm("select attachments, attachment_count, body from public.social_messages where id=$1", [r.message_id]))[0];
    expect(m.attachment_count).toBe(1); expect(JSON.stringify(m.attachments)).not.toMatch(/https?:/); expect(m.attachments[0]).toMatchObject({ idx: 0, kind: "image" });
    expect((await svc("select public.crm_social_attachment_get($1,0) r", [r.message_id]))[0].r.url).toMatch(/^https:\/\/scontent/);
    expect((await conv(r.conversation_id!)).last_message_preview).toBe("[image]");
  });
  it("historical import adds messages without unread counts, notifications or status changes", async () => {
    const before = (await adm("select count(*)::int n from public.notifications"))[0].n;
    const r = await ingest({ participant_id: "igsid-H", message_id: "h-1", historical: true, timestamp: "2026-01-01T10:00:00Z" });
    const c = await conv(r.conversation_id!);
    expect(c.unread_count).toBe(0); expect(c.awaiting_reply).toBe(false); expect(new Date(c.first_inbound_at).toISOString()).toBe("2026-01-01T10:00:00.000Z");
    expect((await adm("select count(*)::int n from public.notifications"))[0].n).toBe(before);
  });
});

describe("visibility and assignment", () => {
  let c1 = "";
  it("counsellors see only conversations assigned to them; administrators see all; only administrators assign", async () => {
    c1 = (await ingest({ participant_id: "igsid-V", message_id: "v-1" })).conversation_id!;
    expect(await as(ana, "select id from public.social_conversations where id=$1", [c1])).toHaveLength(0);
    await fail(assign(ana, c1, ana), /Administrator|permission/i);
    await assign(admin, c1, ana);
    expect(await as(ana, "select id from public.social_conversations where id=$1", [c1])).toHaveLength(1);
    expect(await as(ben, "select id from public.social_conversations where id=$1", [c1])).toHaveLength(0);
    expect(await as(ana, "select id from public.social_messages where conversation_id=$1", [c1])).toHaveLength(1);
    expect(await as(ben, "select id from public.social_messages where conversation_id=$1", [c1])).toHaveLength(0);
    await fail(as(ben, "select public.crm_social_add_note($1,'x')", [c1]), /not found or access denied/);
    await fail(as(ben, "select public.crm_social_set_status($1,'CLOSED')", [c1]), /not found or access denied/);
    await fail(as(ben, "select public.crm_social_mark_read($1)", [c1]), /not found or access denied/);
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='SOCIAL_ASSIGNED'", [ana]))[0].n).toBe(1);
    await assign(admin, c1, ben); expect(await as(ana, "select id from public.social_conversations where id=$1", [c1])).toHaveLength(0);
    await assign(admin, c1, ana);
    await fail(assign(admin, c1, admin), /active counsellor/);
  });
  it("a new message notifies the assignee once while unread; reading clears the unread count", async () => {
    await as(ana, "select public.crm_social_mark_read($1)", [c1]);
    const n0 = (await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='SOCIAL_MESSAGE'", [ana]))[0].n;
    await ingest({ participant_id: "igsid-V", message_id: "v-2" }); await ingest({ participant_id: "igsid-V", message_id: "v-3" });
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='SOCIAL_MESSAGE'", [ana]))[0].n).toBe(n0 + 1);
    await as(ana, "select public.crm_social_mark_read($1)", [c1]); expect((await conv(c1)).unread_count).toBe(0);
    await fail(as(ana, "update public.social_conversations set unread_count = 0 where id=$1", [c1]), /permission denied/);
  });
  it("notes are internal, append-only and only visible to people with access", async () => {
    await as(ana, "select public.crm_social_add_note($1,'Asked about B.Tech CSE')", [c1]);
    expect(await as(ana, "select body from public.social_notes where conversation_id=$1", [c1])).toHaveLength(1);
    expect(await as(ben, "select body from public.social_notes where conversation_id=$1", [c1])).toHaveLength(0);
    await fail(adm("update public.social_notes set body='x' where conversation_id=$1", [c1]), /append-only/);
    await fail(as(ana, "select public.crm_social_add_note($1,'   ')", [c1]), /Write a note/);
  });
});

describe("replies, statuses and response time", () => {
  it("a reply moves the conversation on, sets the first-response time once, and records who sent it", async () => {
    const r = await ingest({ participant_id: "igsid-R", message_id: "r-1", timestamp: new Date(Date.now() - 600_000).toISOString() });
    await assign(admin, r.conversation_id!, ana);
    const o = await outbound(r.conversation_id!, { message_id: "mid-out-1" });
    expect(o.status).toBe("SENT");
    let c = await conv(r.conversation_id!);
    expect(c).toMatchObject({ status: "IN_CONVERSATION", awaiting_reply: false }); expect(c.first_response_seconds).toBeGreaterThanOrEqual(595); expect(c.first_response_seconds).toBeLessThan(700);
    const first = c.first_response_seconds; await outbound(r.conversation_id!); c = await conv(r.conversation_id!); expect(c.first_response_seconds).toBe(first);
    expect((await adm("select sent_by from public.social_messages where external_message_id='mid-out-1'"))[0].sent_by).toBe(ana);
    await ingest({ participant_id: "igsid-R", message_id: "r-2", body: "thanks" });
    expect(await conv(r.conversation_id!)).toMatchObject({ status: "AWAITING_RESPONSE", awaiting_reply: true });
  });
  it("a failed send is recorded as failed and changes nothing else; a test conversation never sends", async () => {
    const r = await ingest({ participant_id: "igsid-F", message_id: "f-1" });
    await outbound(r.conversation_id!, { status: "FAILED", message_id: null, error: "window closed" });
    expect((await conv(r.conversation_id!))).toMatchObject({ status: "NEW_ENQUIRY", first_response_seconds: null });
    expect((await adm("select status from public.social_messages where conversation_id=$1 and direction='OUTBOUND'", [r.conversation_id]))[0].status).toBe("FAILED");
    const t = await ingest({ account_external_id: TST, participant_id: "t-1", message_id: "t-m1" });
    await fail(outbound(t.conversation_id!), /Test conversations never send/);
    await fail(as(ana, "select public.crm_social_record_outbound('{}'::jsonb)"), /permission denied/);
  });
  it("the webhook echo of a message the CRM just sent is not duplicated and keeps the sender", async () => {
    const r = await ingest({ participant_id: "igsid-E", message_id: "e-1" });
    await ingest({ participant_id: "igsid-E", direction: "OUTBOUND", is_echo: true, message_id: "echo-1", body: "Hi from the page" });      // echo arrives first
    await outbound(r.conversation_id!, { message_id: "echo-1", body: "Hi from the page" });                                                   // then the CRM records its own send
    expect((await adm("select count(*)::int n from public.social_messages where external_message_id='echo-1'"))[0].n).toBe(1);
    expect((await adm("select sent_by from public.social_messages where external_message_id='echo-1'"))[0].sent_by).toBe(ana);
    expect((await conv(r.conversation_id!)).first_response_seconds).not.toBeNull();
  });
  it("delivery and read receipts only move a status forward", async () => {
    const r = await ingest({ participant_id: "igsid-D", message_id: "d-1" });
    await outbound(r.conversation_id!, { message_id: "d-out" });
    const rc = (k: string, m: object) => svc("select public.crm_social_receipt($1::jsonb) n", [JSON.stringify({ platform: "INSTAGRAM", account_external_id: IG, participant_id: "igsid-D", kind: k, ...m })]).then((x) => x[0].n);
    expect(await rc("delivery", { message_ids: ["d-out"] })).toBe(1);
    expect((await adm("select status from public.social_messages where external_message_id='d-out'"))[0].status).toBe("DELIVERED");
    expect(await rc("read", { watermark: new Date(Date.now() + 1000).toISOString() })).toBe(1);
    expect(await rc("delivery", { message_ids: ["d-out"] })).toBe(0);
    expect((await adm("select status from public.social_messages where external_message_id='d-out'"))[0].status).toBe("READ");
  });
  it("status rules: staff set statuses, never 'Converted' by hand; a student who writes again reopens a closed conversation", async () => {
    const r = await ingest({ participant_id: "igsid-S", message_id: "s-1" }); await assign(admin, r.conversation_id!, ana);
    await fail(as(ana, "select public.crm_social_set_status($1,'CONVERTED_TO_LEAD')", [r.conversation_id]), /valid status/);
    await as(ana, "select public.crm_social_set_status($1,'QUALIFIED')", [r.conversation_id]); expect((await conv(r.conversation_id!)).qualified_at).not.toBeNull();
    await as(ana, "select public.crm_social_set_status($1,'CLOSED')", [r.conversation_id]); expect((await conv(r.conversation_id!)).awaiting_reply).toBe(false);
    await ingest({ participant_id: "igsid-S", message_id: "s-2", body: "I am back" });
    expect(await conv(r.conversation_id!)).toMatchObject({ status: "AWAITING_RESPONSE", awaiting_reply: true, closed_at: null });
    await as(ana, "select public.crm_social_set_status($1,'SPAM')", [r.conversation_id]); await ingest({ participant_id: "igsid-S", message_id: "s-3" });
    expect((await conv(r.conversation_id!)).status).toBe("SPAM");                                                                        // spam stays spam
  });
});

describe("collecting details, conversion and linking", () => {
  it("contact details are validated and volunteered, never assumed", async () => {
    const r = await ingest({ participant_id: "igsid-K", message_id: "k-1" }); await assign(admin, r.conversation_id!, ana);
    await fail(as(ana, "select public.crm_social_update_contact($1,$2::jsonb)", [r.conversation_id, JSON.stringify({ mobile: "12345" })]), /valid 10-digit/);
    await fail(as(ana, "select public.crm_social_update_contact($1,$2::jsonb)", [r.conversation_id, JSON.stringify({ email: "nope" })]), /valid email/);
    await as(ana, "select public.crm_social_update_contact($1,$2::jsonb)", [r.conversation_id, JSON.stringify({ full_name: "Kiran Rao", programme: "B.Tech", city: "Hyderabad", state: "Telangana" })]);
    expect(await conv(r.conversation_id!)).toMatchObject({ contact_name: "Kiran Rao", contact_programme: "B.Tech", contact_mobile: null });
  });
  it("a counsellor converts a genuine enquiry: a new lead appears in All Leads / New Leads under them, the conversation stays linked for good", async () => {
    const r = await ingest({ participant_id: "igsid-L", participant_name: "Lakshmi", message_id: "l-1" }); await assign(admin, r.conversation_id!, ana);
    await fail(convert(ana, r.conversation_id!, { full_name: "Lakshmi Devi" }), /valid 10-digit mobile/);
    const m = mobile(); const res = await convert(ana, r.conversation_id!, { full_name: "Lakshmi Devi", mobile: m, programme: "B.Sc", qualification: "Class 12", state: "Telangana", city: "Warangal" });
    expect(res).toMatchObject({ created: true, matched: false }); expect(res.lead_code).toMatch(/^SRU27-/);
    const l = (await adm("select * from public.leads where id=$1", [res.lead_id]))[0];
    expect(l).toMatchObject({ full_name: "Lakshmi Devi", mobile: e164(m), assigned_to: ana, stage: "NEW_LEAD", acquisition_source: "META", acquisition_platform: "instagram", is_synthetic: false, programme: "B.Sc" });
    expect((await as(ana, "select id from public.leads where id=$1 and stage='NEW_LEAD'", [res.lead_id])).length).toBe(1);           // visible in My Leads / New Leads
    expect(await as(ben, "select id from public.leads where id=$1", [res.lead_id])).toHaveLength(0);
    expect(await conv(r.conversation_id!)).toMatchObject({ status: "CONVERTED_TO_LEAD", lead_id: res.lead_id }); expect((await conv(r.conversation_id!)).converted_at).not.toBeNull();
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1 and enquiry_type='social_message'", [res.lead_id]))[0].n).toBe(1);
    expect(await convert(ana, r.conversation_id!)).toMatchObject({ already_linked: true, lead_id: res.lead_id });                       // repeating changes nothing
    expect((await adm("select count(*)::int n from public.leads where mobile=$1", [e164(m)]))[0].n).toBe(1);
    await fail(adm("update public.social_conversations set lead_id=null where id=$1", [r.conversation_id]), /stays linked/);
    await fail(adm("update public.leads set lead_code='SRU27-999999' where id=$1", [res.lead_id]), /immutable|permanent|cannot be changed/i);
    await ingest({ participant_id: "igsid-L", message_id: "l-2", body: "more questions" }); expect((await conv(r.conversation_id!)).status).toBe("CONVERTED_TO_LEAD");
  });
  it("an administrator converts an unassigned conversation, choosing the counsellor; a counsellor may not choose", async () => {
    const r = await ingest({ participant_id: "igsid-M", message_id: "m-1x" });
    const res = await convert(admin, r.conversation_id!, { full_name: "Meena K", mobile: mobile() }, ben);
    expect((await adm("select assigned_to from public.leads where id=$1", [res.lead_id]))[0].assigned_to).toBe(ben);
    expect((await conv(r.conversation_id!)).assigned_to).toBe(ben);
    const r2 = await ingest({ participant_id: "igsid-M2", message_id: "m-2x" }); await assign(admin, r2.conversation_id!, ana);
    await fail(convert(ana, r2.conversation_id!, { full_name: "X Y", mobile: mobile() }, ben), /Only an administrator can choose/);
    await fail(convert(ben, r2.conversation_id!, { full_name: "X Y", mobile: mobile() }), /not found or access denied/);
  });
  it("a student already in the CRM from the website is matched, not duplicated; the website lead keeps its source and gains the social touchpoint", async () => {
    const m = mobile();
    const w = (await svc("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "WEBSITE", acquisition_source: "WEBSITE", external_id: `web-${m}`, full_name: "Sunil Kumar", mobile: m, programme: "MBA", admission_year: 2027, consent: true })]))[0].r;
    await adm("update public.leads set assigned_to=$2, assigned_at=now() where id=$1", [w.lead_id, ana]);
    const r = await ingest({ participant_id: "igsid-W", participant_name: "Sunil", message_id: "w-1" }); await assign(admin, r.conversation_id!, ana);
    const cand = (await as(ana, "select public.crm_social_update_contact($1,$2::jsonb)", [r.conversation_id, JSON.stringify({ mobile: m })]), (await as(ana, "select public.crm_social_match_candidates($1) r", [r.conversation_id]))[0].r);
    expect(cand).toHaveLength(1); expect(cand[0].id).toBe(w.lead_id);
    const res = await convert(ana, r.conversation_id!, { full_name: "Sunil Kumar" });
    expect(res).toMatchObject({ created: false, matched: true, lead_id: w.lead_id });
    expect((await adm("select count(*)::int n from public.leads where mobile=$1", [e164(m)]))[0].n).toBe(1);
    expect((await adm("select acquisition_source from public.leads where id=$1", [w.lead_id]))[0].acquisition_source).toBe("WEBSITE");
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1", [w.lead_id]))[0].n).toBe(2);
    expect(await conv(r.conversation_id!)).toMatchObject({ lead_id: w.lead_id, status: "CONVERTED_TO_LEAD" });
  });
  it("the same student on Instagram and Facebook ends up on one lead", async () => {
    const m = mobile();
    const a = await ingest({ participant_id: "igsid-X", participant_name: "Zoya Khan", message_id: "x-a" }); await assign(admin, a.conversation_id!, ana);
    const b = await ingest({ platform: "FACEBOOK", account_external_id: FB, participant_id: "psid-X", participant_name: "Zoya Khan", message_id: "x-b" }); await assign(admin, b.conversation_id!, ana);
    const ra = await convert(ana, a.conversation_id!, { full_name: "Zoya Khan", mobile: m }); const rb = await convert(ana, b.conversation_id!, { full_name: "Zoya Khan", mobile: m });
    expect(ra.created).toBe(true); expect(rb).toMatchObject({ created: false, matched: true, lead_id: ra.lead_id });
    expect((await adm("select count(*)::int n from public.leads where mobile=$1", [e164(m)]))[0].n).toBe(1);
    const acts = (await adm("select summary from public.lead_activities where lead_id=$1", [ra.lead_id])).map((r: any) => r.summary).join(" | ");   // wording of the repeat enquiry
    expect(acts).toMatch(/Facebook Messenger message/); expect(acts).not.toMatch(/Meta Lead Ads/);
  });
  it("a parent's shared mobile with a different student name is flagged for Duplicate Review, never merged", async () => {
    const m = mobile();
    const w = (await svc("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "WEBSITE", acquisition_source: "WEBSITE", external_id: `web2-${m}`, full_name: "Priya Sharma", mobile: m, admission_year: 2027 })]))[0].r;
    const r = await ingest({ participant_id: "igsid-P", participant_name: "Rohit Sharma", message_id: "p-1" });
    const res = await convert(admin, r.conversation_id!, { full_name: "Rohit Sharma", mobile: m }, ana);
    expect(res).toMatchObject({ created: true, flagged_for_review: true }); expect(res.lead_id).not.toBe(w.lead_id);
    expect((await adm("select count(*)::int n from public.duplicate_candidates where status='OPEN' and ((lead_id=$1 and matched_lead_id=$2) or (lead_id=$2 and matched_lead_id=$1))", [res.lead_id, w.lead_id]))[0].n).toBe(1);
    expect((await adm("select merged_into from public.leads where id in ($1,$2)", [res.lead_id, w.lead_id])).every((x: any) => x.merged_into === null)).toBe(true);
  });
  it("a counsellor cannot attach themselves to a student another counsellor owns (the whole conversion rolls back)", async () => {
    const m = mobile();
    const w = (await svc("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "WEBSITE", acquisition_source: "WEBSITE", external_id: `web3-${m}`, full_name: "Dev Anand", mobile: m, admission_year: 2027 })]))[0].r;
    await adm("update public.leads set assigned_to=$2, assigned_at=now() where id=$1", [w.lead_id, ben]);
    const r = await ingest({ participant_id: "igsid-Q", participant_name: "Dev Anand", message_id: "q-1" }); await assign(admin, r.conversation_id!, ana);
    const enq = (await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1", [w.lead_id]))[0].n;
    await fail(convert(ana, r.conversation_id!, { full_name: "Dev Anand", mobile: m }), /handled by someone else/);
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1", [w.lead_id]))[0].n).toBe(enq);
    expect((await conv(r.conversation_id!)).lead_id).toBeNull();
    expect((await as(ana, "select public.crm_social_match_candidates($1) r", [r.conversation_id]))[0].r).toHaveLength(0);
  });
  it("link an existing lead: allowed only for leads the actor can see, same data scope, once", async () => {
    const lead = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: "Link Target", mobile: mobile(), programme: "BBA" }), ana]))[0].r.lead_id;
    const other = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: "Other Target", mobile: mobile() }), ben]))[0].r.lead_id;
    const r = await ingest({ participant_id: "igsid-LK", message_id: "lk-1" }); await assign(admin, r.conversation_id!, ana);
    await fail(as(ana, "select public.crm_social_link_lead($1,$2)", [r.conversation_id, other]), /not found or access denied/);
    await as(ana, "select public.crm_social_link_lead($1,$2)", [r.conversation_id, lead]);
    expect(await conv(r.conversation_id!)).toMatchObject({ lead_id: lead, status: "CONVERTED_TO_LEAD" });
    await fail(as(ana, "select public.crm_social_link_lead($1,$2)", [r.conversation_id, lead]), /already linked/);
    const t = await ingest({ account_external_id: TST, participant_id: "t-link", message_id: "t-l1" });
    await fail(as(admin, "select public.crm_social_link_lead($1,$2)", [t.conversation_id, lead]), /Test and production/);
  });
  it("a linked conversation counts as communication in the secure lead deletion (explicit confirmation needed) and survives the lead", async () => {
    const lead = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: "Delete Probe", mobile: mobile() }), ana]))[0].r.lead_id;
    const r = await ingest({ participant_id: "igsid-DEL", message_id: "del-1" }); await assign(admin, r.conversation_id!, ana);
    await as(ana, "select public.crm_social_link_lead($1,$2)", [r.conversation_id, lead]);
    const pv = (await as(admin, "select public.crm_lead_delete_preview($1::uuid[],'PRODUCTION') r", [[lead]]))[0].r;
    expect(pv.requires_activity_confirmation).toBe(true); expect(JSON.stringify(pv.activity_summary)).toMatch(/Instagram \/ Facebook conversation/);
    await fail(as(admin, "select public.crm_lead_delete_execute($1::uuid[],'PRODUCTION','DELETE LEAD',false,null)", [[lead]]), /Confirm that this activity/);
    await as(admin, "select public.crm_lead_delete_execute($1::uuid[],'PRODUCTION','DELETE LEAD',true,null)", [[lead]]);
    expect((await conv(r.conversation_id!)).lead_id).toBeNull();                                                                           // the conversation and its history remain
    expect((await adm("select count(*)::int n from public.social_messages where conversation_id=$1", [r.conversation_id]))[0].n).toBe(1);
  });
  it("a follow-up scheduled on a linked conversation joins the normal follow-up queue", async () => {
    const lead = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: "Follow Probe", mobile: mobile() }), ana]))[0].r.lead_id;
    const r = await ingest({ participant_id: "igsid-FU", message_id: "fu-1" }); await assign(admin, r.conversation_id!, ana);
    const at = new Date(Date.now() + 86_400_000).toISOString();
    expect((await as(ana, "select public.crm_social_set_followup($1,$2,'Call after 5pm') r", [r.conversation_id, at]))[0].r.follow_up_id).toBeNull();      // not a lead yet: kept on the conversation
    expect((await conv(r.conversation_id!)).follow_up_at).not.toBeNull();
    await as(ana, "select public.crm_social_link_lead($1,$2)", [r.conversation_id, lead]);
    expect((await as(ana, "select public.crm_social_set_followup($1,$2,'Call after 5pm') r", [r.conversation_id, at]))[0].r.follow_up_id).not.toBeNull();
    expect((await adm("select count(*)::int n from public.follow_ups where lead_id=$1", [lead]))[0].n).toBe(1);
  });
});

describe("templates", () => {
  it("administrators manage templates; counsellors read the active ones only", async () => {
    const tid = (await as(admin, "select public.crm_social_template_save($1::jsonb) id", [JSON.stringify({ category: "custom", title: "Hostel info", language: "hi", body: "छात्रावास की जानकारी" })]))[0].id;
    await fail(as(ana, "select public.crm_social_template_save($1::jsonb)", [JSON.stringify({ title: "x", language: "en", body: "x" })]), /Administrator|permission/i);
    await fail(as(admin, "select public.crm_social_template_save($1::jsonb)", [JSON.stringify({ title: "x", language: "fr", body: "x" })]), /English, Telugu or Hindi/);
    expect((await as(ana, "select id from public.social_reply_templates")).length).toBe(28);
    await as(admin, "select public.crm_social_template_save($1::jsonb)", [JSON.stringify({ id: tid, body: "छात्रावास", is_active: false })]);
    expect((await as(ana, "select id from public.social_reply_templates")).length).toBe(27);
    expect((await as(admin, "select id from public.social_reply_templates")).length).toBe(28);
    await fail(as(ana, "update public.social_reply_templates set body='x'"), /permission denied/);
  });
});

describe("dashboard numbers", () => {
  it("count conversations (not messages), split by platform, exclude spam and test data, and show a counsellor only their own", async () => {
    await adm("delete from public.social_conversations where true").catch(async () => { await adm("select set_config('app.maintenance','on',false)"); await adm("delete from public.social_conversations"); });
    await adm("select set_config('app.maintenance','off',false)");
    const a = await ingest({ participant_id: "s-a", message_id: "st-1" }); await ingest({ participant_id: "s-a", message_id: "st-2" }); await ingest({ participant_id: "s-a", message_id: "st-3" });       // 3 messages, 1 enquiry
    const b = await ingest({ platform: "FACEBOOK", account_external_id: FB, participant_id: "s-b", message_id: "st-4" });
    const c = await ingest({ participant_id: "s-c", message_id: "st-5" }); const d = await ingest({ participant_id: "s-d", message_id: "st-6" });
    await ingest({ account_external_id: TST, participant_id: "s-t", message_id: "st-7" });
    await assign(admin, a.conversation_id!, ana); await assign(admin, b.conversation_id!, ben);
    await as(admin, "select public.crm_social_set_status($1,'SPAM')", [d.conversation_id]); await as(admin, "select public.crm_social_set_status($1,'QUALIFIED')", [c.conversation_id]);
    await outbound(a.conversation_id!);
    const s = await stats(admin);
    expect(s).toMatchObject({ total: 3, instagram: 2, facebook: 1, unread: 4, unassigned: 1, awaiting_response: 1, qualified: 1, converted: 0 });
    expect(s.avg_first_response_seconds).not.toBeNull();
    expect(await stats(ana)).toMatchObject({ total: 1, instagram: 1, facebook: 0, unassigned: 0 });
    expect(await stats(ben)).toMatchObject({ total: 1, facebook: 1 });
    expect((await stats(admin, "TEST")).total).toBe(1);
    expect((await as(ana, "select public.crm_social_unread_count('PRODUCTION') n"))[0].n).toBe(1);        // a's unread stays until she reads it? replies do not clear it
    await as(ana, "select public.crm_social_mark_read($1)", [a.conversation_id]);
    expect((await as(ana, "select public.crm_social_unread_count('PRODUCTION') n"))[0].n).toBe(0);
    const conv1 = await convert(admin, c.conversation_id!, { full_name: "Sai Teja", mobile: mobile() }, ana);
    expect(conv1.created).toBe(true); expect((await stats(admin)).converted).toBe(1); expect((await stats(admin)).qualified).toBe(0);
    const ov = (await as(admin, "select public.crm_social_overview() r"))[0].r;
    expect(ov.platforms.INSTAGRAM.conversations).toBeGreaterThan(0);
    await fail(as(ana, "select public.crm_social_overview()"), /Administrator|permission/i);
  });
});
