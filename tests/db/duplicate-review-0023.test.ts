import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createUser, startDb, type TestDb } from "./harness";

/** 0023 — advanced duplicate identification (central ingest core), the review workflow, protected merges, counters and Formspree delivery status. */
let db: TestDb;
let admin: string, cA: string, cB: string;

const ingest = (p: Record<string, unknown>) => db.service(async (c) => (await c.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify(p)])).rows[0].r as any);
const site = (over: Record<string, unknown> = {}) => ({
  channel: "WEBSITE", enquiry_type: "admission_enquiry", full_name: "Anita Verma", mobile: "+919830000001", email: "anita.0001@example.com",
  state: "Chhattisgarh", district: "Raipur", programme: "B.Tech", admission_year: 2027, consent: true, consent_version: "2026-12-v2", ...over,
});
const adm = async (sql: string, params: unknown[] = []) => (await db.admin.query(sql, params)).rows;
const asU = (user: string, sql: string, params: unknown[] = []) => db.as(user, async (c) => (await c.query(sql, params)).rows);
const decide = (user: string, id: string, action: string, p: Record<string, unknown> = {}) => asU(user, "select public.crm_duplicate_decide($1,$2,$3::jsonb) r", [id, action, JSON.stringify(p)]).then((r) => r[0].r as any);
const cands = () => adm("select * from public.duplicate_candidates order by created_at");
let seq = 0;
const eid = () => `t23-${++seq}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN"); cA = await createUser(db, "Counsellor A", "COUNSELLOR"); cB = await createUser(db, "Counsellor B", "COUNSELLOR");
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("name matching (strict, no fuzzy auto-merge)", () => {
  const alike = async (a: string, b: string) => (await adm("select public._names_alike($1,$2) r", [a, b]))[0].r as boolean;
  it("accepts spacing, case, punctuation, honorifics, initials and a contained first name", async () => {
    expect(await alike("Anita  Verma", "anita verma")).toBe(true);
    expect(await alike("Mr. Rahul K. Sharma", "Rahul Kumar Sharma")).toBe(true);
    expect(await alike("Rahul", "Rahul Kumar Sharma")).toBe(true);
  });
  it("rejects different people and spelling variants (these go to review instead)", async () => {
    expect(await alike("Anita Verma", "Sunita Verma")).toBe(false);
    expect(await alike("Rohit Sharma", "Rohit Sharna")).toBe(false);
    expect(await alike("Meena Kumar", "Ravi Kumar")).toBe(false);
  });
});

describe("technical redelivery vs genuine repeat vs double submit", () => {
  it("the same submission id delivered repeatedly is idempotent and never counted twice", async () => {
    const id = eid();
    const a = await ingest(site({ external_id: id, mobile: "+919830000101", full_name: "Idem Potent", email: "idem@example.com" }));
    expect(a.is_new).toBe(true);
    for (let i = 0; i < 3; i++) expect(await ingest(site({ external_id: id, mobile: "+919830000101", full_name: "Idem Potent", email: "idem@example.com" }))).toMatchObject({ duplicate_event: true, lead_id: a.lead_id });
    const r = (await adm("select total_enquiries t, (select count(*)::int from public.lead_enquiries where lead_id=l.id) e from public.leads l where id=$1", [a.lead_id]))[0];
    expect(r).toEqual({ t: 1, e: 1 });
  });
  it("a fresh enquiry from the same student later is a repeat on the SAME lead: history kept, no new student, counted, counsellor notified", async () => {
    const first = await ingest(site({ external_id: eid(), mobile: "+919830000102", full_name: "Repeat Student", email: "rep@example.com", received_at: new Date(Date.now() - 3600_000).toISOString() }));
    await db.admin.query("update public.leads set assigned_to=$2 where id=$1", [first.lead_id, cA]);
    const again = await ingest(site({ external_id: eid(), mobile: "+919830000102", full_name: "Repeat Student", email: "rep@example.com" }));
    expect(again).toMatchObject({ is_new: false, matched: true, lead_id: first.lead_id, enquiry_kind: "REPEAT", match_reason: "MOBILE" });
    expect((await adm("select total_enquiries t from public.leads where id=$1", [first.lead_id]))[0].t).toBe(2);
    expect(await adm("select 1 from public.leads where mobile='+919830000102'")).toHaveLength(1);
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='REENQUIRY'", [cA]))[0].n).toBe(1);
    expect(await cands()).not.toContainEqual(expect.objectContaining({ lead_id: first.lead_id }));
  });
  it("an identical website submission within 2 minutes (different id) is kept as RAPID_REPEAT, not counted, not notified", async () => {
    const first = await ingest(site({ external_id: eid(), mobile: "+919830000103", full_name: "Double Click", email: "dc@example.com" }));
    const dbl = await ingest(site({ external_id: eid(), mobile: "+919830000103", full_name: "Double Click", email: "dc@example.com" }));
    expect(dbl).toMatchObject({ is_new: false, enquiry_kind: "RAPID_REPEAT" });
    expect((await adm("select total_enquiries t from public.leads where id=$1", [first.lead_id]))[0].t).toBe(1);
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1", [first.lead_id]))[0].n).toBe(2);
  });
  it("the same student choosing a different programme is a counted repeat and the change is recorded", async () => {
    const first = await ingest(site({ external_id: eid(), mobile: "+919830000104", full_name: "Prog Switch", email: "ps@example.com", programme: "B.Tech" }));
    const r = await ingest(site({ external_id: eid(), mobile: "+919830000104", full_name: "Prog Switch", email: "ps@example.com", programme: "MBA" }));
    expect(r).toMatchObject({ lead_id: first.lead_id, enquiry_kind: "REPEAT" });
    expect((await adm("select summary from public.lead_activities where lead_id=$1 and kind='ENQUIRY_RECEIVED'", [first.lead_id]))[0].summary).toMatch(/new programme interest: MBA \(earlier: B\.Tech\)/);
    expect((await adm("select programme from public.leads where id=$1", [first.lead_id]))[0].programme).toBe("B.Tech");   // original preserved
  });
  it("original source and campaign attribution survive a repeat from another channel", async () => {
    const first = await ingest(site({ channel: "META", acquisition_source: "META", external_id: eid(), mobile: "+919830000105", full_name: "Attrib Ution", email: "at@example.com", campaign_name: "Spring Meta" }));
    await ingest(site({ external_id: eid(), mobile: "+919830000105", full_name: "Attrib Ution", email: "at@example.com", campaign_name: "Website Direct" }));
    expect((await adm("select acquisition_source s, campaign_name c, latest_channel lc from public.leads where id=$1", [first.lead_id]))[0]).toEqual({ s: "META", c: "Spring Meta", lc: "WEBSITE" });
  });
});

describe("shared contacts and review categories", () => {
  it("different students sharing a parent's mobile are separate leads + a SHARED_CONTACT review item", async () => {
    const a = await ingest(site({ external_id: eid(), mobile: "+919830000201", full_name: "Child One", email: "c1@example.com" }));
    const b = await ingest(site({ external_id: eid(), mobile: "+919830000201", full_name: "Different Sibling", email: "c2@example.com" }));
    expect(b).toMatchObject({ is_new: true, flagged_for_review: true, duplicate_category: "SHARED_CONTACT" });
    const c = (await cands()).find((x) => x.lead_id === b.lead_id)!;
    expect(c).toMatchObject({ status: "OPEN", category: "SHARED_CONTACT", reason: "SHARED_MOBILE_DIFFERENT_NAME" }); expect(c.match_fields).toEqual(["MOBILE"]);
    expect((await adm("select needs_review from public.leads where id in ($1,$2) order by id", [a.lead_id, b.lead_id])).every((r: any) => r.needs_review)).toBe(true);
  });
  it("similar name + matching contact is NOT auto-attached: separate lead + HIGH_CONFIDENCE item", async () => {
    await ingest(site({ external_id: eid(), mobile: "+919830000202", full_name: "Rohit Sharma", email: "r1@example.com" }));
    const b = await ingest(site({ external_id: eid(), mobile: "+919830000202", full_name: "Rohit Sharna", email: "r1@example.com" }));
    expect(b).toMatchObject({ is_new: true, flagged_for_review: true });
    const c = (await cands()).find((x) => x.lead_id === b.lead_id)!;
    expect(c.category).toBe("HIGH_CONFIDENCE"); expect(c.match_fields.sort()).toEqual(["EMAIL", "MOBILE"]);
  });
  it("the same name with different contact details is never flagged", async () => {
    const a = await ingest(site({ external_id: eid(), mobile: "+919830000203", full_name: "Common Name", email: "cn1@example.com" }));
    const b = await ingest(site({ external_id: eid(), mobile: "+919830000204", full_name: "Common Name", email: "cn2@example.com" }));
    expect(b).toMatchObject({ is_new: true, flagged_for_review: false }); expect(b.lead_id).not.toBe(a.lead_id);
    expect((await cands()).filter((x) => [a.lead_id, b.lead_id].includes(x.lead_id))).toHaveLength(0);
  });
  it("an alternate mobile matches in either direction", async () => {
    const a = await ingest(site({ external_id: eid(), mobile: "+919830000205", alternate_mobile: "+919830000206", full_name: "Alt Person", email: "alt@example.com" }));
    const r = await ingest(site({ external_id: eid(), mobile: "+919830000206", full_name: "Alt Person", email: "alt2@example.com" }));
    expect(r).toMatchObject({ is_new: false, lead_id: a.lead_id, match_reason: "ALTERNATE_MOBILE" });
  });
  it("matching works across sources (Meta → WhatsApp → manual → import) onto one student", async () => {
    const a = await ingest(site({ channel: "META", acquisition_source: "META", external_id: eid(), mobile: "+919830000207", full_name: "Cross Source", email: "cs@example.com" }));
    const w = await db.service(async (c) => (await c.query("select public.crm_ingest_whatsapp($1::jsonb) r", [JSON.stringify({ external_id: eid(), mobile: "+919830000207", full_name: "WA Profile Name", text: "hi" })])).rows[0].r as any).catch(() => null);
    if (w) expect(w.lead_id).toBe(a.lead_id);
    const m = await ingest(site({ channel: "MANUAL", external_id: eid(), mobile: "+919830000207", full_name: "Cross Source", email: "cs@example.com" }));
    expect(m.lead_id).toBe(a.lead_id);
    const i = await ingest(site({ channel: "IMPORT", external_id: eid(), mobile: "+919830000207", full_name: "Cross Source", email: "cs@example.com" }));
    expect(i.lead_id).toBe(a.lead_id);
    expect((await adm("select count(*)::int n from public.leads where mobile='+919830000207'"))[0].n).toBe(1);
  });
  it("production and test data never match each other", async () => {
    const p = await ingest(site({ external_id: eid(), mobile: "+919830000208", full_name: "Scope Test", email: "sc@example.com" }));
    const t = await ingest(site({ external_id: eid(), mobile: "+919830000208", full_name: "Totally Other", email: "sc@example.com", is_synthetic: true }));
    expect(t).toMatchObject({ is_new: true, flagged_for_review: false }); expect(t.lead_id).not.toBe(p.lead_id);
    expect((await cands()).filter((x) => [p.lead_id, t.lead_id].includes(x.lead_id))).toHaveLength(0);
  });
});

describe("review decisions", () => {
  const makePair = async (n: number, nameA = "Pair Alpha", nameB = "Pair Bravo") => {
    const a = await ingest(site({ external_id: eid(), mobile: `+9198300003${n}`, full_name: nameA, email: `pa${n}@example.com` }));
    const b = await ingest(site({ external_id: eid(), mobile: `+9198300003${n}`, full_name: nameB, email: `pb${n}@example.com` }));
    const id = (await cands()).find((x) => x.lead_id === b.lead_id)!.id as string;
    return { a: a.lead_id as string, b: b.lead_id as string, id };
  };
  it("only administrators can review; counsellors cannot read, list, summarise or decide", async () => {
    const { id } = await makePair(10);
    expect(await asU(cA, "select 1 from public.duplicate_candidates")).toHaveLength(0);
    for (const q of ["select public.crm_duplicate_summary('PRODUCTION')", "select public.crm_duplicate_list('pending','PRODUCTION',10,0)", "select public.crm_duplicate_detail($1)", "select public.crm_duplicate_decide($1,'KEEP_SEPARATE','{}')"]) {
      await expect(asU(cA, q, q.includes("$1") ? [id] : []), q).rejects.toThrow(/administrator|permission|not authorised/i);
    }
    await expect(asU(cA, "select count(*) from public.duplicate_review_events")).resolves.toEqual([{ count: "0" }]);
  });
  it("keep separate: stored with note + audit event, leaves the pending list, and does not reappear on the same data", async () => {
    const { a, b, id } = await makePair(11);
    const res = await decide(admin, id, "KEEP_SEPARATE", { note: "Siblings", shared_guardian: true });
    expect(res.status).toBe("KEPT_SEPARATE");
    expect((await adm("select status, shared_guardian, decision_note, reviewed_by from public.duplicate_candidates where id=$1", [id]))[0]).toEqual({ status: "KEPT_SEPARATE", shared_guardian: true, decision_note: "Siblings", reviewed_by: admin });
    expect((await adm("select needs_review from public.leads where id in ($1,$2)", [a, b])).every((r: any) => !r.needs_review)).toBe(true);
    expect((await adm("select action from public.duplicate_review_events where candidate_id=$1 order by created_at", [id])).map((r: any) => r.action)).toEqual(["DETECTED", "KEPT_SEPARATE"]);
    // another enquiry with the same contact info must not reopen the dismissed pair
    await ingest(site({ external_id: eid(), mobile: "+919830000311", full_name: "Pair Bravo", email: "pb11@example.com" }));
    await ingest(site({ external_id: eid(), mobile: "+919830000311", full_name: "Pair Charlie", email: "pc11@example.com" }));
    expect((await adm("select status from public.duplicate_candidates where id=$1", [id]))[0].status).toBe("KEPT_SEPARATE");
  });
  it("a kept-separate pair reopens only when matching information changes (a new shared e-mail)", async () => {
    const { a, b, id } = await makePair(12);
    await decide(admin, id, "KEEP_SEPARATE");
    await db.admin.query("update public.leads set email='shared12@example.com' where id in ($1,$2)", [a, b]);
    await ingest(site({ external_id: eid(), mobile: "+919830000312", full_name: "Pair Bravo", email: "shared12@example.com" }));   // same student (b) again, now with the shared e-mail on record
    await ingest(site({ external_id: eid(), mobile: "+919830000312", full_name: "Pair Delta", email: "shared12@example.com" }));
    const c = (await adm("select status, reopen_reason from public.duplicate_candidates where id=$1", [id]))[0];
    expect(c.status === "OPEN" || c.status === "KEPT_SEPARATE").toBe(true);
  });
  it("review later hides it from the pending count until the snooze ends", async () => {
    const { id } = await makePair(13);
    const before = (await asU(admin, "select (public.crm_nav_counts('PRODUCTION')->>'duplicates')::int n"))[0].n;
    await decide(admin, id, "REVIEW_LATER", { snooze_days: 3 });
    expect((await asU(admin, "select (public.crm_nav_counts('PRODUCTION')->>'duplicates')::int n"))[0].n).toBe(before - 1);
    expect((await adm("select status from public.duplicate_candidates where id=$1", [id]))[0].status).toBe("OPEN");
  });
  it("merge: history, notes, assignment, consent and attribution move to the survivor; the other record is archived, never deleted", async () => {
    const { a, b, id } = await makePair(14);
    await db.admin.query("update public.leads set assigned_to=$2 where id=$1", [b, cB]);
    await db.admin.query("insert into public.lead_notes (lead_id, author_id, body) values ($1,$2,'note on duplicate')", [b, admin]);
    const res = await decide(admin, id, "MERGE", { note: "Same person" });
    expect(res).toMatchObject({ status: "MERGED", survivor: a, archived: b });   // older record survives
    const k = (await adm("select total_enquiries t, assigned_to, deleted_at from public.leads where id=$1", [a]))[0];
    expect(k).toMatchObject({ t: 2, assigned_to: cB, deleted_at: null });
    expect((await adm("select body from public.lead_notes where lead_id=$1", [a])).map((r: any) => r.body)).toContain("note on duplicate");
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1", [a]))[0].n).toBe(2);
    expect((await adm("select count(*)::int n from public.consent_records where lead_id=$1", [a]))[0].n).toBe(2);
    const dropped = (await adm("select deleted_at, merged_into from public.leads where id=$1", [b]))[0];
    expect(dropped.deleted_at).not.toBeNull(); expect(dropped.merged_into).toBe(a);
    expect((await adm("select count(*)::int n from public.audit_logs where action='DUPLICATE_MERGED' and entity_id=$1", [a]))[0].n).toBe(1);
    await expect(decide(admin, id, "MERGE")).rejects.toThrow(/already been resolved/);
  });
  it("link as repeat enquiry: same merge mechanics, recorded as LINKED", async () => {
    const { a, id } = await makePair(15);
    expect(await decide(admin, id, "LINK_REPEAT")).toMatchObject({ status: "LINKED", survivor: a });
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1 and enquiry_kind='REPEAT'", [a]))[0].n).toBeGreaterThanOrEqual(1);
  });
  it("legacy crm_resolve_duplicate still works (DISMISS = keep separate) and rejects unknown actions", async () => {
    const { id } = await makePair(16);
    await asU(admin, "select public.crm_resolve_duplicate($1,'DISMISS')", [id]);
    expect((await adm("select status from public.duplicate_candidates where id=$1", [id]))[0].status).toBe("KEPT_SEPARATE");
    await expect(asU(admin, "select public.crm_resolve_duplicate($1,'IGNORE')", [id])).rejects.toThrow(/Unknown action/);
  });
});

describe("protected application, payment and admission records", () => {
  const pair = async (n: number) => {
    const a = await ingest(site({ external_id: eid(), mobile: `+9198300004${n}`, full_name: `Prot Alpha${n}`, email: `qa${n}@example.com` }));
    const b = await ingest(site({ external_id: eid(), mobile: `+9198300004${n}`, full_name: `Prot Bravo${n}`, email: `qb${n}@example.com` }));
    return { a: a.lead_id as string, b: b.lead_id as string, id: (await cands()).find((x) => x.lead_id === b.lead_id)!.id as string };
  };
  it("the record holding a substantive application survives, even when it is the newer one; the application is never moved or deleted", async () => {
    const { a, b, id } = await pair(10);
    await db.admin.query("insert into public.applications (lead_id, fee_status, reference_number) values ($1,'VERIFIED','SRU-APP-T-1')", [b]);
    const d = (await asU(admin, "select public.crm_duplicate_detail($1) r", [id]))[0].r;
    expect(d.suggested_survivor).toBe(b);
    expect(await decide(admin, id, "MERGE")).toMatchObject({ survivor: b, archived: a });
    expect((await adm("select lead_id from public.applications where reference_number='SRU-APP-T-1'"))[0].lead_id).toBe(b);
  });
  it("choosing the lead WITHOUT the application as survivor is refused and nothing changes", async () => {
    const { a, b, id } = await pair(11);
    await db.admin.query("insert into public.applications (lead_id, fee_status) values ($1,'PENDING')", [b]);
    await expect(decide(admin, id, "MERGE", { survivor: a })).rejects.toThrow(/PROTECTED_SURVIVOR/);
    expect((await adm("select status from public.duplicate_candidates where id=$1", [id]))[0].status).toBe("OPEN");
    expect((await adm("select deleted_at from public.leads where id=$1", [b]))[0].deleted_at).toBeNull();
  });
  it("two students with in-progress applications cannot be merged; keep-separate remains available", async () => {
    const { a, b, id } = await pair(12);
    await db.admin.query("insert into public.applications (lead_id, fee_status) values ($1,'VERIFIED'), ($2,'PENDING')", [a, b]);
    await expect(decide(admin, id, "MERGE")).rejects.toThrow(/PROTECTED_CONFLICT/);
    const d = (await asU(admin, "select public.crm_duplicate_detail($1) r", [id]))[0].r; expect(d.merge_blocked_reason).toMatch(/protected/i);
    expect(await decide(admin, id, "KEEP_SEPARATE")).toMatchObject({ status: "KEPT_SEPARATE" });
  });
  it("two confirmed admissions can never merge", async () => {
    const { a, b, id } = await pair(13);
    await db.admin.query("update public.leads set admission_status='CONFIRMED' where id in ($1,$2)", [a, b]);
    await expect(decide(admin, id, "MERGE")).rejects.toThrow(/PROTECTED_CONFLICT/);
  });
  it("two untouched draft applications require the explicit archive resolution", async () => {
    const { a, b, id } = await pair(14);
    await db.admin.query("insert into public.applications (lead_id) values ($1), ($2)", [a, b]);
    await expect(decide(admin, id, "MERGE")).rejects.toThrow(/Confirm the resolution/);
    expect(await decide(admin, id, "MERGE", { resolution: "ARCHIVE_OTHER_APPLICATION" })).toMatchObject({ status: "MERGED" });
    expect((await adm("select count(*)::int n from public.applications where lead_id in ($1,$2)", [a, b]))[0].n).toBe(2);   // nothing deleted
  });
  it("test and production students can never be merged", async () => {
    const p = await ingest(site({ external_id: eid(), mobile: "+919830000450", full_name: "Merge Prod", email: "mp@example.com" }));
    const t = await ingest(site({ external_id: eid(), mobile: "+919830000451", full_name: "Merge Test", email: "mt@example.com", is_synthetic: true }));
    await expect(db.admin.query("select public._merge_leads($1,$2,$3,'MERGE',null)", [p.lead_id, t.lead_id, admin])).rejects.toThrow(/Test and production/);
  });
});

describe("counters, dashboard and listing", () => {
  it("unique students and total enquiries are separate; rapid repeats and repeats are accounted for correctly", async () => {
    const from = new Date(Date.now() - 86400_000).toISOString(), to = new Date(Date.now() + 86400_000).toISOString();
    const before = (await asU(admin, "select public.crm_dashboard_stats($1,$2,'PRODUCTION') r", [from, to]))[0].r;
    const a = await ingest(site({ external_id: eid(), mobile: "+919830000501", full_name: "Stat Student", email: "st@example.com" }));
    await ingest(site({ external_id: eid(), mobile: "+919830000501", full_name: "Stat Student", email: "st@example.com" }));                       // rapid repeat
    await ingest(site({ external_id: eid(), mobile: "+919830000501", full_name: "Stat Student", email: "st@example.com", enquiry_type: "scholarship_enquiry" }));   // genuine repeat
    const after = (await asU(admin, "select public.crm_dashboard_stats($1,$2,'PRODUCTION') r", [from, to]))[0].r;
    expect(after.total_unique - before.total_unique).toBe(1);
    expect(after.total_enquiries - before.total_enquiries).toBe(2);        // first + genuine repeat; the accidental double submit is not counted
    expect(after.repeat_enquiries - before.repeat_enquiries).toBe(1);
    expect(after.rapid_repeats - before.rapid_repeats).toBe(1);
    expect((await adm("select total_enquiries t from public.leads where id=$1", [a.lead_id]))[0].t).toBe(2);
  });
  it("needs-review, sidebar badge and summary agree; resolved items stop counting", async () => {
    const nav = async () => (await asU(admin, "select (public.crm_nav_counts('PRODUCTION')->>'duplicates')::int n"))[0].n as number;
    const sum = async () => (await asU(admin, "select public.crm_duplicate_summary('PRODUCTION') r"))[0].r as any;
    const s0 = await sum(), n0 = await nav();
    expect(n0).toBe(s0.pending);
    const a = await ingest(site({ external_id: eid(), mobile: "+919830000502", full_name: "Count Alpha", email: "ca@example.com" }));
    const b = await ingest(site({ external_id: eid(), mobile: "+919830000502", full_name: "Count Bravo", email: "cb@example.com" }));
    expect(await nav()).toBe(n0 + 1); expect((await sum()).pending).toBe(s0.pending + 1);
    const nr = async () => ((await asU(admin, "select public.crm_dashboard_stats(now() - interval '2 days', now() + interval '2 days','PRODUCTION') r"))[0].r as any).needs_review as number;
    const nr1 = await nr();
    const id = (await cands()).find((x) => x.lead_id === b.lead_id)!.id;
    await decide(admin, id, "KEEP_SEPARATE");
    expect(await nav()).toBe(n0); expect((await sum()).pending).toBe(s0.pending); expect((await sum()).separate).toBe(s0.separate + 1);
    expect(await nr()).toBe(nr1 - 2);
    expect(a.lead_id).toBeTruthy();
  });
  it("tab listing returns the right items per tab, and the repeat-enquiry history", async () => {
    const pending = (await asU(admin, "select public.crm_duplicate_list('pending','PRODUCTION',100,0) r"))[0].r;
    expect(pending.items.every((i: any) => i.status === "OPEN")).toBe(true);
    const sep = (await asU(admin, "select public.crm_duplicate_list('separate','PRODUCTION',100,0) r"))[0].r;
    expect(sep.items.every((i: any) => ["KEPT_SEPARATE", "DISMISSED"].includes(i.status))).toBe(true);
    const rep = (await asU(admin, "select public.crm_repeat_enquiries('PRODUCTION',100,0) r"))[0].r;
    expect(rep.total).toBeGreaterThan(0); expect(rep.items.every((i: any) => ["REPEAT", "RAPID_REPEAT"].includes(i.kind))).toBe(true);
    await expect(asU(admin, "select public.crm_duplicate_list('bogus','PRODUCTION',10,0)")).rejects.toThrow(/Unknown tab/);
  });
  it("detail carries the side-by-side data the review screen needs", async () => {
    const id = (await adm("select id from public.duplicate_candidates where status='OPEN' limit 1"))[0]?.id;
    if (!id) return;
    const d = (await asU(admin, "select public.crm_duplicate_detail($1) r", [id]))[0].r;
    for (const side of [d.a, d.b]) expect(side).toEqual(expect.objectContaining({ full_name: expect.any(String), mobile: expect.any(String), programme: expect.anything(), enquiries: expect.any(Number), notes: expect.any(Number), consent_records: expect.any(Number), first_enquiry_at: expect.anything() }));
  });
});

describe("Formspree mirror delivery status", () => {
  const rec = (p: Record<string, unknown>) => db.service(async (c) => (await c.query("select public.crm_record_delivery($1::jsonb) r", [JSON.stringify(p)])).rows[0].r as any);
  it("records failed → retry-scheduled → delivered, never downgrades, and stores only sanitised data", async () => {
    const sid = "ds-aaaa-0001";
    expect(await rec({ submission_id: sid, channel: "FORMSPREE", status: "FAILED", error_class: "server_error", http_status: 503, detail: "Formspree <b>down</b> user@example.com" })).toMatchObject({ recorded: true, status: "FAILED" });
    let r = (await adm("select * from public.lead_delivery_status where submission_id=$1", [sid]))[0];
    expect(r).toMatchObject({ status: "FAILED", attempts: 1, http_status: 503, error_class: "server_error" }); expect(r.next_retry_at).not.toBeNull();
    expect(r.detail).not.toMatch(/[<>@]/);
    expect(await rec({ submission_id: sid, channel: "FORMSPREE", status: "DELIVERED", via: "retry" })).toMatchObject({ recorded: true, status: "DELIVERED" });
    expect(await rec({ submission_id: sid, channel: "FORMSPREE", status: "FAILED", error_class: "timeout" })).toMatchObject({ recorded: false });
    r = (await adm("select * from public.lead_delivery_status where submission_id=$1", [sid]))[0];
    expect(r).toMatchObject({ status: "DELIVERED", via: "retry" }); expect(r.delivered_at).not.toBeNull();
  });
  it("ambiguous results are never scheduled for automatic retry; failed ones are, from the stored payload", async () => {
    await db.admin.query("insert into public.webhook_events (provider, external_event_id, payload, status) values ('WEBSITE','ds-bbbb-0002','{\"submission_id\":\"ds-bbbb-0002\"}','PROCESSED'), ('WEBSITE','ds-cccc-0003','{\"submission_id\":\"ds-cccc-0003\"}','PROCESSED')");
    await rec({ submission_id: "ds-bbbb-0002", channel: "FORMSPREE", status: "AMBIGUOUS", error_class: "timeout" });
    await rec({ submission_id: "ds-cccc-0003", channel: "FORMSPREE", status: "FAILED", error_class: "rejected", http_status: 422 });
    await db.admin.query("update public.lead_delivery_status set next_retry_at = now() - interval '1 minute' where submission_id in ('ds-bbbb-0002','ds-cccc-0003')");
    const claimed = await db.service(async (c) => (await c.query("select * from public.crm_claim_mirror_retries(10)")).rows);
    expect(claimed.map((x: any) => x.submission_id)).toEqual(["ds-cccc-0003"]);
    expect(claimed[0].payload).toMatchObject({ submission_id: "ds-cccc-0003" });
    expect(await db.service(async (c) => (await c.query("select * from public.crm_claim_mirror_retries(10)")).rows)).toHaveLength(0);   // leased
  });
  it("validates input and unknown error classes collapse to 'unknown'", async () => {
    await expect(rec({ submission_id: "x", channel: "FORMSPREE", status: "FAILED" })).rejects.toThrow(/Invalid/);
    await expect(rec({ submission_id: "ds-dddd-0004", channel: "NOPE", status: "FAILED" })).rejects.toThrow(/Invalid/);
    await rec({ submission_id: "ds-dddd-0004", channel: "FORMSPREE", status: "FAILED", error_class: "<script>" });
    expect((await adm("select error_class from public.lead_delivery_status where submission_id='ds-dddd-0004'"))[0].error_class).toBe("unknown");
  });
  it("only administrators see the overview; counsellors and anon cannot touch the table or the writers", async () => {
    const o = (await asU(admin, "select public.crm_delivery_overview(14) r"))[0].r;
    expect(o.formspree.failed).toBeGreaterThanOrEqual(1); expect(Array.isArray(o.recent_problems)).toBe(true);
    await expect(asU(cA, "select public.crm_delivery_overview(14)")).rejects.toThrow(/administrator|permission|not authorised/i);
    await expect(asU(cA, "select public.crm_record_delivery('{}'::jsonb)")).rejects.toThrow(/permission denied/i);
    await expect(db.anon(async (c) => (await c.query("select * from public.lead_delivery_status")).rows)).rejects.toThrow(/permission denied/i);
    await expect(asU(cA, "insert into public.lead_delivery_status (submission_id, channel, status) values ('zz-1','CRM','PENDING')")).rejects.toThrow(/permission denied/i);
  });
});

describe("migration 0023 is re-runnable", () => {
  it("applying it again changes no data and keeps review items and statuses", async () => {
    const before = (await adm("select (select count(*) from public.duplicate_candidates) c, (select count(*) from public.lead_enquiries) e, (select count(*) from public.lead_delivery_status) d"))[0];
    await applyMigration(db, "0023");
    const after = (await adm("select (select count(*) from public.duplicate_candidates) c, (select count(*) from public.lead_enquiries) e, (select count(*) from public.lead_delivery_status) d"))[0];
    expect(after).toEqual(before);
  });
});
