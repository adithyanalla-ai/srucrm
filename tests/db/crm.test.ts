import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

let db: TestDb;
let admin: string, cA: string, cB: string;

const ingest = (p: Record<string, unknown>) =>
  db.service(async (c) => (await c.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify(p)])).rows[0].r as any);

const website = (over: Record<string, unknown> = {}) => ({
  channel: "WEBSITE", enquiry_type: "admission_enquiry", full_name: "Anita Verma", mobile: "+919812300001",
  email: `${String(over.mobile ?? "+919812300001").replace(/\D/g, "")}@example.com`,
  state: "Chhattisgarh", district: "Raipur", qualification: "Passed Class 12 – Science (PCM)", programme: "B.Tech", admission_year: 2027,
  consent: true, consent_version: "2026-12-v2", ...over,
});

async function updateLead(user: string, args: Record<string, unknown>) {
  const keys = Object.keys(args);
  const casts: Record<string, string> = {
    p_stage: "::public.lead_stage", p_call_outcome: "::public.call_outcome", p_priority: "::public.lead_priority", p_follow_up_at: "::timestamptz",
    p_follow_up_type: "::public.follow_up_type", p_follow_up_priority: "::public.lead_priority", p_fields: "::jsonb",
  };
  const sql = `select public.crm_update_lead(${keys.map((k, i) => `${k} => $${i + 1}${casts[k] ?? ""}`).join(", ")}) r`;
  return db.as(user, async (c) => (await c.query(sql, keys.map((k) => (k === "p_fields" ? JSON.stringify(args[k]) : args[k])))).rows[0].r as any);
}

const rows = async (user: string, sql: string, params: unknown[] = []) => db.as(user, async (c) => (await c.query(sql, params)).rows);
const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN");
  cA = await createUser(db, "Counsellor A", "COUNSELLOR");
  cB = await createUser(db, "Counsellor B", "COUNSELLOR");
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("TEST 1 — website ingestion", () => {
  it("stores the lead and the admin sees it", async () => {
    const r = await ingest(website({ external_id: "sub-001", utm_source: "instagram", utm_medium: "paid_social", utm_campaign: "btech-2027" }));
    expect(r.is_new).toBe(true);
    const leads = await rows(admin, "select lead_code, full_name, mobile, stage, acquisition_source, assigned_to from public.leads");
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ full_name: "Anita Verma", mobile: "+919812300001", stage: "NEW_LEAD", assigned_to: null });
    const notif = await rows(admin, "select kind from public.notifications");
    expect(notif.map((n) => n.kind)).toContain("NEW_LEAD");
  });
  it("accepts incomplete leads (mobile only)", async () => {
    const r = await ingest({ channel: "WEBSITE", external_id: "sub-incomplete", mobile: "98123 00077" });
    expect(r.is_new).toBe(true);
    const l = await rows(admin, "select full_name, mobile from public.leads where id=$1", [r.lead_id]);
    expect(l[0]).toMatchObject({ full_name: "Unknown student", mobile: "+919812300077" });
  });
});

describe("TEST 2/3/4 — assignment, status update, follow-up", () => {
  let leadId: string;
  it("admin assigns; counsellor A sees it immediately, counsellor B does not", async () => {
    leadId = (await rows(admin, "select id from public.leads where mobile='+919812300001'"))[0].id;
    const n = await db.as(admin, async (c) => (await c.query("select public.crm_assign_leads($1::uuid[], $2) n", [[leadId], cA])).rows[0].n);
    expect(n).toBe(1);
    expect(await rows(cA, "select id from public.leads")).toHaveLength(1);
    expect(await rows(cB, "select id from public.leads")).toHaveLength(0);
    const notes = await rows(cA, "select kind from public.notifications");
    expect(notes.map((x) => x.kind)).toContain("LEAD_ASSIGNED");
    const hist = await rows(admin, "select assigned_to, method from public.lead_assignments where lead_id=$1", [leadId]);
    expect(hist).toHaveLength(1);
  });

  it("counsellor A marks Interested; history keeps previous and new stage; admin sees update", async () => {
    const before = (await rows(cA, "select version from public.leads where id=$1", [leadId]))[0].version;
    const r = await updateLead(cA, { p_lead_id: leadId, p_expected_version: before, p_stage: "INTERESTED", p_call_outcome: "CONNECTED", p_note: "Wants hostel info" });
    expect(r.stage).toBe("INTERESTED");
    const h = await rows(admin, "select previous_stage, new_stage, changed_by, note from public.lead_status_history where lead_id=$1", [leadId]);
    expect(h).toEqual([{ previous_stage: "NEW_LEAD", new_stage: "INTERESTED", changed_by: cA, note: "Wants hostel info" }]);
    const stats = (await rows(admin, "select public.crm_dashboard_stats('2000-01-01','2100-01-01') s"))[0].s;
    expect(stats.interested).toBe(1);
    expect(stats.contacted).toBe(1);
  });

  it("unanswered follow-up call never moves an Interested lead backwards", async () => {
    await updateLead(cA, { p_lead_id: leadId, p_call_outcome: "NOT_ANSWERED" });
    const l = (await rows(cA, "select stage, contact_attempts, latest_call_outcome from public.leads where id=$1", [leadId]))[0];
    expect(l).toMatchObject({ stage: "INTERESTED", contact_attempts: 2, latest_call_outcome: "NOT_ANSWERED" });
  });

  it("callback requires a follow-up date, then creates a persistent follow-up visible to both workspaces", async () => {
    await expect(updateLead(cA, { p_lead_id: leadId, p_call_outcome: "CALLBACK_REQUESTED" })).rejects.toThrow(/follow-up date is required/);
    const at = hours(24);
    const r = await updateLead(cA, { p_lead_id: leadId, p_call_outcome: "CALLBACK_REQUESTED", p_follow_up_at: at });
    expect(r.follow_up_id).toBeTruthy();
    expect(await rows(cA, "select id from public.follow_ups where lead_id=$1", [leadId])).toHaveLength(1);
    expect(await rows(admin, "select id from public.follow_ups where lead_id=$1", [leadId])).toHaveLength(1);
    const next = (await rows(admin, "select next_follow_up_at from public.leads where id=$1", [leadId]))[0].next_follow_up_at;
    expect(new Date(next).getTime()).toBe(new Date(at).getTime());
  });

  it("cron: mode runners are locked/logged/idempotent, anon cannot call them, migration re-applies without error", async () => {
    await updateLead(cA, { p_lead_id: leadId, p_follow_up_at: hours(0.2) });
    const r1 = await db.service(async (c) => (await c.query("select public.crm_cron_run('upcoming') r")).rows[0].r);
    expect(r1.upcoming_notified).toBe(1);
    const r2 = await db.service(async (c) => (await c.query("select public.crm_cron_run('upcoming') r")).rows[0].r);
    expect(r2.upcoming_notified).toBe(0);
    const log = await db.admin.query("select status from public.cron_job_runs where job = 'reminders:upcoming'");
    expect(log.rows.length).toBe(2); expect(log.rows.every((x: any) => x.status === "OK")).toBe(true);
    await expect(db.service(async (c) => c.query("select public.crm_cron_run('bogus')"))).rejects.toThrow();
    await expect(db.as(cA, async (c) => c.query("select public.crm_cron_run('upcoming')"))).rejects.toThrow();
    const sql = (await import("node:fs")).readFileSync((await import("node:path")).resolve(__dirname, "../../supabase/migrations/0007_supabase_cron.sql"), "utf8");
    await db.admin.query(sql);   // idempotent re-run
    await db.admin.query(sql);
  });

  it("reminders: upcoming and overdue notifications fire from the database and never auto-complete", async () => {
    await updateLead(cA, { p_lead_id: leadId, p_follow_up_at: hours(0.2) });   // due in ~12 minutes
    const first = await db.service(async (c) => (await c.query("select public.crm_run_reminders() r")).rows[0].r);
    expect(first.upcoming_notified).toBe(1);
    const again = await db.service(async (c) => (await c.query("select public.crm_run_reminders() r")).rows[0].r);
    expect(again.upcoming_notified).toBe(0);                                      // idempotent
    await db.admin.query("update public.follow_ups set scheduled_at = now() - interval '2 hours' where status='PENDING' and scheduled_at < now() + interval '1 hour'");
    const od = await db.service(async (c) => (await c.query("select public.crm_run_reminders() r")).rows[0].r);
    expect(od.overdue_notified).toBeGreaterThanOrEqual(1);
    const st = await rows(admin, "select status from public.follow_ups where scheduled_at < now()");
    expect(st.every((s) => s.status === "PENDING")).toBe(true);
    expect((await rows(cA, "select kind from public.notifications")).map((n) => n.kind)).toEqual(expect.arrayContaining(["FOLLOW_UP_UPCOMING", "FOLLOW_UP_OVERDUE"]));
    const stats = (await rows(cA, "select public.crm_dashboard_stats('2000-01-01','2100-01-01') s"))[0].s;
    expect(stats.overdue).toBeGreaterThanOrEqual(1);
  });

  it("closure reason is required for not-interested leads", async () => {
    const r = await ingest(website({ external_id: "sub-close", full_name: "Closer Test", mobile: "+919812300555" }));
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[r.lead_id], cA]));
    await expect(updateLead(cA, { p_lead_id: r.lead_id, p_stage: "NOT_INTERESTED" })).rejects.toThrow(/closure reason is required/);
    await updateLead(cA, { p_lead_id: r.lead_id, p_stage: "NOT_INTERESTED", p_closure_reason: "Joined another university" });
    await expect(updateLead(cA, { p_lead_id: r.lead_id, p_stage: "CONTACTED" })).rejects.toThrow(/closed/);
    await db.as(admin, (c) => c.query("select public.crm_reopen_lead($1, 'CONTACTED', 'Student called back')", [r.lead_id]));
    expect((await rows(admin, "select stage, closure_reason from public.leads where id=$1", [r.lead_id]))[0]).toEqual({ stage: "CONTACTED", closure_reason: null });
  });
});

describe("TEST 5 — reassignment", () => {
  it("B gets the lead, A loses access, history survives", async () => {
    const leadId = (await rows(admin, "select id from public.leads where mobile='+919812300001'"))[0].id;
    const histBefore = (await rows(admin, "select count(*)::int n from public.lead_activities where lead_id=$1", [leadId]))[0].n;
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2, 'Workload balancing')", [[leadId], cB]));
    expect(await rows(cB, "select id from public.leads where id=$1", [leadId])).toHaveLength(1);
    expect(await rows(cA, "select id from public.leads where id=$1", [leadId])).toHaveLength(0);
    expect(await rows(cA, "select id from public.lead_notes where lead_id=$1", [leadId])).toHaveLength(0);
    expect(await rows(cA, "select id from public.call_logs where lead_id=$1", [leadId])).toHaveLength(0);
    await expect(updateLead(cA, { p_lead_id: leadId, p_note: "sneaky" })).rejects.toThrow(/access denied/);
    // B sees the full prior history
    expect((await rows(cB, "select count(*)::int n from public.lead_notes where lead_id=$1", [leadId]))[0].n).toBe(1);
    expect((await rows(cB, "select count(*)::int n from public.call_logs where lead_id=$1", [leadId]))[0].n).toBeGreaterThanOrEqual(3);
    const histAfter = (await rows(admin, "select count(*)::int n from public.lead_activities where lead_id=$1", [leadId]))[0].n;
    expect(histAfter).toBeGreaterThan(histBefore);
    // pending follow-ups moved with the lead
    expect((await rows(cB, "select count(*)::int n from public.follow_ups where lead_id=$1 and status='PENDING'", [leadId]))[0].n).toBeGreaterThanOrEqual(1);
    expect((await rows(admin, "select count(*)::int n from public.lead_assignments where lead_id=$1", [leadId]))[0].n).toBe(2);
    expect((await rows(cB, "select kind from public.notifications")).map((n) => n.kind)).toContain("LEAD_REASSIGNED");
  });
  it("refuses to assign to an unavailable or deactivated counsellor", async () => {
    const lead = await ingest(website({ external_id: "sub-unavail", full_name: "Unavail Test", mobile: "+919812300666" }));
    const cC = await createUser(db, "Counsellor C", "COUNSELLOR");
    await db.as(admin, (c) => c.query("select public.crm_update_counsellor($1, null, null, null, false, null)", [cC]));
    await expect(db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[lead.lead_id], cC]))).rejects.toThrow(/not active and available/);
    await db.as(admin, (c) => c.query("select public.crm_update_counsellor($1, null, null, false, true, null)", [cC]));
    await expect(db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[lead.lead_id], cC]))).rejects.toThrow(/not active and available/);
  });
});

describe("TEST 6 — duplicate detection across channels", () => {
  it("Meta + Website + WhatsApp collapse into one lead with three touchpoints", async () => {
    const meta = await ingest({ channel: "META", acquisition_source: "META", platform: "instagram", external_id: "meta-lead-1", full_name: "Rohit Sharma",
      mobile: "98765 43210", campaign_name: "BTech Reels", campaign_id: "c1", ad_id: "a1", ad_name: "Ad 1", programme: "B.Tech", consent: true });
    expect(meta.is_new).toBe(true);
    const web = await ingest(website({ external_id: "sub-rohit", full_name: "Rohit K Sharma", mobile: "+919876543210", email: "rohit@x.com", utm_source: "instagram", utm_medium: "paid" }));
    expect(web).toMatchObject({ is_new: false, matched: true, match_reason: "MOBILE" });
    const wa = await db.service(async (c) => (await c.query("select public.crm_ingest_whatsapp($1::jsonb) r", [JSON.stringify({ wa_id: "919876543210", profile_name: "Rohit", message_id: "wamid.1", body: "Hi, fees?" })])).rows[0].r as any);
    expect(wa.lead_id).toBe(meta.lead_id);
    const lead = (await rows(admin, "select acquisition_source, acquisition_platform, latest_channel, total_enquiries, email from public.leads where id=$1", [meta.lead_id]))[0];
    expect(lead).toEqual({ acquisition_source: "META", acquisition_platform: "instagram", latest_channel: "WHATSAPP", total_enquiries: 3, email: "rohit@x.com" });
    expect((await rows(admin, "select count(*)::int n from public.lead_enquiries where lead_id=$1", [meta.lead_id]))[0].n).toBe(3);
    expect((await rows(admin, "select count(*)::int n from public.leads where mobile='+919876543210'"))[0].n).toBe(1);
    // follow-up WhatsApp messages append, they do not create new enquiries or leads
    await db.service((c) => c.query("select public.crm_ingest_whatsapp($1::jsonb)", [JSON.stringify({ wa_id: "919876543210", message_id: "wamid.2", body: "Hello?" })]));
    expect((await rows(admin, "select count(*)::int n from public.lead_enquiries where lead_id=$1", [meta.lead_id]))[0].n).toBe(3);
    const conv = (await rows(admin, "select unread_count from public.whatsapp_conversations where wa_id='919876543210'"))[0];
    expect(conv.unread_count).toBe(2);
  });

  it("a Meta-ad website enquiry keeps channel WEBSITE but attribution META, counted once", async () => {
    const r = await ingest(website({ external_id: "sub-ad", full_name: "Meera Joshi", mobile: "+919000000042", acquisition_source: "META", platform: "instagram", utm_source: "instagram", utm_medium: "paid_social" }));
    const l = (await rows(admin, "select acquisition_source, latest_channel from public.leads where id=$1", [r.lead_id]))[0];
    expect(l).toEqual({ acquisition_source: "META", latest_channel: "WEBSITE" });
    const src = (await rows(admin, "select public.crm_source_analytics('2000-01-01','2100-01-01') s"))[0].s as any[];
    expect(src.find((x) => x.key === "INSTAGRAM").unique_leads).toBeGreaterThanOrEqual(2);
  });

  it("same mobile but a different student name is NOT auto-merged — it is queued for review", async () => {
    await ingest(website({ external_id: "sub-p1", full_name: "Kavya Reddy", mobile: "+919111111111", email: "k1@x.com" }));
    const sib = await ingest(website({ external_id: "sub-p2", full_name: "Pranav Singhal", mobile: "+919111111111", email: "p@x.com" }));
    expect(sib.is_new).toBe(true);
    expect(sib.flagged_for_review).toBe(true);
    const d = await rows(admin, "select reason, status from public.duplicate_candidates");
    expect(d).toEqual([{ reason: "SHARED_MOBILE_DIFFERENT_NAME", status: "OPEN" }]);   // exactly one: nothing else was flagged
    expect((await rows(cA, "select 1 from public.duplicate_candidates"))).toHaveLength(0);       // admin-only
    // admin merges after review
    const id = (await rows(admin, "select id from public.duplicate_candidates"))[0].id;
    await db.as(admin, (c) => c.query("select public.crm_resolve_duplicate($1, 'MERGE')", [id]));
    expect((await rows(admin, "select count(*)::int n from public.leads where mobile='+919111111111'"))[0].n).toBe(1);
  });
});

describe("TEST 7 — permission security (row-level security + RPC checks)", () => {
  it("a counsellor cannot read, update or assign another counsellor's data, and cannot write tables directly", async () => {
    const leadOfB = (await rows(admin, "select id from public.leads where assigned_to=$1 limit 1", [cB]))[0].id;
    expect(await rows(cA, "select id from public.leads where id=$1", [leadOfB])).toHaveLength(0);
    await expect(updateLead(cA, { p_lead_id: leadOfB, p_stage: "CONTACTED" })).rejects.toThrow(/access denied/);
    await expect(db.as(cA, (c) => c.query("update public.leads set assigned_to=$1 where id=$2", [cA, leadOfB]))).rejects.toThrow(/permission denied/);
    await expect(db.as(cA, (c) => c.query("update public.user_profiles set role='ADMIN' where id=$1", [cA]))).rejects.toThrow(/permission denied/);
    await expect(db.as(cA, (c) => c.query("delete from public.lead_notes"))).rejects.toThrow(/permission denied/);
    await expect(db.as(cA, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[leadOfB], cA]))).rejects.toThrow(/Administrator permission/);
    await expect(db.as(cA, (c) => c.query("select public.crm_update_counsellor($1, null, null, null, null, 999)", [cA]))).rejects.toThrow(/Administrator permission/);
    for (const t of ["integration_settings", "webhook_events", "audit_logs", "import_jobs", "advertising_metrics"]) {
      expect(await rows(cA, `select 1 from public.${t}`)).toHaveLength(0);
    }
    await expect(db.as(cA, (c) => c.query("select public.crm_team_performance('2000-01-01','2100-01-01')"))).rejects.toThrow(/Administrator permission/);
    // service-only functions are not callable by browsers
    await expect(db.as(cA, (c) => c.query("select public.crm_ingest_lead('{}')"))).rejects.toThrow(/permission denied/);
    // counsellors only see their own profile row; directory exposes names only
    expect(await rows(cA, "select id from public.user_profiles")).toHaveLength(1);
    expect(Object.keys((await rows(cA, "select * from public.user_directory limit 1"))[0]).sort()).toEqual(["full_name", "id", "is_active", "role"]);
  });
  it("a deactivated counsellor loses all access immediately", async () => {
    const x = await createUser(db, "Counsellor X", "COUNSELLOR");
    const l = await ingest(website({ external_id: "sub-x", full_name: "Xavier T", mobile: "+919222222222" }));
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[l.lead_id], x]));
    expect(await rows(x, "select 1 from public.leads")).toHaveLength(1);
    await db.as(admin, (c) => c.query("select public.crm_update_counsellor($1, null, null, false, null, null)", [x]));
    expect(await rows(x, "select 1 from public.leads")).toHaveLength(0);
    await expect(updateLead(x, { p_lead_id: l.lead_id, p_note: "x" })).rejects.toThrow(/inactive|access denied/);
    expect((await rows(admin, "select assigned_to from public.leads where id=$1", [l.lead_id]))[0].assigned_to).toBe(x);   // ownership preserved
  });
  it("history and audit tables are append-only even for administrators", async () => {
    await expect(db.admin.query("update public.audit_logs set action='x'")).rejects.toThrow(/append-only/);
    await expect(db.admin.query("delete from public.lead_status_history")).rejects.toThrow(/append-only/);
    await expect(db.admin.query("delete from public.lead_activities")).rejects.toThrow(/append-only/);
  });
});

describe("TEST 8 — admission confirmation", () => {
  it("only an administrator can verify, after the application is complete; metrics update everywhere", async () => {
    const lead = await ingest(website({ external_id: "sub-adm", full_name: "Admit Me", mobile: "+919333333333" }));
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[lead.lead_id], cA]));
    await expect(updateLead(cA, { p_lead_id: lead.lead_id, p_stage: "ADMISSION_CONFIRMED" })).rejects.toThrow(/administrator verification/);
    await updateLead(cA, { p_lead_id: lead.lead_id, p_stage: "QUALIFIED", p_call_outcome: "CONNECTED" });
    await db.as(cA, (c) => c.query("select public.crm_update_application($1, $2::jsonb)", [lead.lead_id, JSON.stringify({ started: true, submitted: true, reference_number: "APP-27-001", document_status: "PENDING" })]));
    expect((await rows(cA, "select stage from public.leads where id=$1", [lead.lead_id]))[0].stage).toBe("APPLICATION_SUBMITTED");
    await expect(db.as(cA, (c) => c.query("select public.crm_update_application($1, $2::jsonb)", [lead.lead_id, JSON.stringify({ document_status: "VERIFIED" })]))).rejects.toThrow(/Only an administrator/);
    await expect(db.as(cA, (c) => c.query("select public.crm_verify_admission($1)", [lead.lead_id]))).rejects.toThrow(/Administrator permission/);
    await expect(db.as(admin, (c) => c.query("select public.crm_verify_admission($1)", [lead.lead_id]))).rejects.toThrow(/must all be verified/);
    await db.as(admin, (c) => c.query("select public.crm_update_application($1, $2::jsonb)", [lead.lead_id, JSON.stringify({ document_status: "VERIFIED", eligibility_status: "VERIFIED", fee_status: "VERIFIED" })]));
    const before = (await rows(admin, "select public.crm_dashboard_stats('2000-01-01','2100-01-01') s"))[0].s;
    await db.as(admin, (c) => c.query("select public.crm_verify_admission($1, 'All documents checked')", [lead.lead_id]));
    const after = (await rows(admin, "select public.crm_dashboard_stats('2000-01-01','2100-01-01') s"))[0].s;
    expect(after.confirmed).toBe(before.confirmed + 1);
    const mine = (await rows(cA, "select public.crm_dashboard_stats('2000-01-01','2100-01-01') s"))[0].s;
    expect(mine.confirmed).toBe(1);
    const perf = ((await rows(admin, "select public.crm_team_performance('2000-01-01','2100-01-01') s"))[0].s as any[]).find((p) => p.id === cA);
    expect(perf.confirmed_admissions).toBe(1);
    const adm = (await rows(admin, "select status, verified_by, credited_counsellor_id from public.admissions where lead_id=$1", [lead.lead_id]))[0];
    expect(adm).toEqual({ status: "VERIFIED", verified_by: admin, credited_counsellor_id: cA });
    expect((await rows(cA, "select stage, admission_status from public.leads where id=$1", [lead.lead_id]))[0]).toEqual({ stage: "ADMISSION_CONFIRMED", admission_status: "CONFIRMED" });
    await expect(updateLead(cA, { p_lead_id: lead.lead_id, p_stage: "CLOSED", p_closure_reason: "x" })).rejects.toThrow(/closed|administrator/i);
  });
});

describe("TEST 9 — webhook reliability / idempotency", () => {
  it("replaying the same Meta event 8 times creates exactly one lead and one enquiry", async () => {
    const payload = { channel: "META", acquisition_source: "META", platform: "facebook", external_id: "meta-replay-1", full_name: "Replay Student", mobile: "+919444444444", campaign_name: "Replay" };
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await ingest(payload));
    expect(results.filter((r) => r.is_new)).toHaveLength(1);
    expect(results.filter((r) => r.duplicate_event)).toHaveLength(7);
    expect((await rows(admin, "select count(*)::int n from public.lead_enquiries where external_id='meta-replay-1'"))[0].n).toBe(1);
    expect((await rows(admin, "select count(*)::int n from public.leads where mobile='+919444444444'"))[0].n).toBe(1);
  });
  it("replaying a WhatsApp message id never duplicates the message", async () => {
    const p = JSON.stringify({ wa_id: "919555555555", profile_name: "Wa Only", message_id: "wamid.replay", body: "Hello" });
    for (let i = 0; i < 4; i++) await db.service((c) => c.query("select public.crm_ingest_whatsapp($1::jsonb)", [p]));
    expect((await rows(admin, "select count(*)::int n from public.whatsapp_messages where wa_message_id='wamid.replay'"))[0].n).toBe(1);
    expect((await rows(admin, "select count(*)::int n from public.leads where mobile='+919555555555'"))[0].n).toBe(1);
  });
  it("webhook_events enforces provider + event id uniqueness", async () => {
    await db.admin.query("insert into public.webhook_events (provider, external_event_id, payload) values ('META','e1','{}')");
    await expect(db.admin.query("insert into public.webhook_events (provider, external_event_id, payload) values ('META','e1','{}')")).rejects.toThrow(/duplicate key/);
  });
});

describe("TEST 10 — concurrency and consistency", () => {
  it("12 simultaneous identical website enquiries (different event ids) produce one lead; every submission is kept, only one is counted", async () => {
    const clients = await Promise.all(Array.from({ length: 12 }, () => db.newClient()));
    try {
      const res = await Promise.all(clients.map((c, i) =>
        c.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify(website({ external_id: `race-${i}`, full_name: "Race Condition", mobile: "+919666666666" }))])));
      expect(res.filter((r) => r.rows[0].r.is_new)).toHaveLength(1);
    } finally { await Promise.all(clients.map((c) => c.end())); }
    expect((await rows(admin, "select count(*)::int n, max(total_enquiries)::int t from public.leads where mobile='+919666666666'"))[0]).toEqual({ n: 1, t: 1 });
    expect((await rows(admin, "select count(*)::int c from public.lead_enquiries e join public.leads l on l.id=e.lead_id where l.mobile='+919666666666'"))[0].c).toBe(12);
  });
  it("12 simultaneous deliveries of the SAME event id produce one enquiry", async () => {
    const clients = await Promise.all(Array.from({ length: 12 }, () => db.newClient()));
    try {
      await Promise.all(clients.map((c) => c.query("select public.crm_ingest_lead($1::jsonb)", [JSON.stringify(website({ external_id: "same-event", full_name: "Same Event", mobile: "+919777777777" }))])));
    } finally { await Promise.all(clients.map((c) => c.end())); }
    expect((await rows(admin, "select count(*)::int n from public.lead_enquiries where external_id='same-event'"))[0].n).toBe(1);
  });
  it("optimistic concurrency: a stale update is rejected instead of silently overwriting", async () => {
    const l = await ingest(website({ external_id: "sub-occ", full_name: "Occ Test", mobile: "+919888888888" }));
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[l.lead_id], cA]));
    const v = (await rows(cA, "select version from public.leads where id=$1", [l.lead_id]))[0].version;
    await updateLead(cA, { p_lead_id: l.lead_id, p_expected_version: v, p_note: "first writer" });
    await expect(updateLead(admin, { p_lead_id: l.lead_id, p_expected_version: v, p_priority: "HIGH" })).rejects.toThrow(/version_conflict/);
    expect((await rows(admin, "select priority from public.leads where id=$1", [l.lead_id]))[0].priority).toBe("MEDIUM");
  });
  it("a failed update rolls back every part (no half-written history)", async () => {
    const l = await ingest(website({ external_id: "sub-rb", full_name: "Rollback Test", mobile: "+919899999999" }));
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[l.lead_id], cA]));
    await expect(updateLead(cA, { p_lead_id: l.lead_id, p_stage: "NOT_ELIGIBLE", p_call_outcome: "CONNECTED", p_note: "should vanish" })).rejects.toThrow(/closure reason/);
    expect((await rows(admin, "select count(*)::int n from public.call_logs where lead_id=$1", [l.lead_id]))[0].n).toBe(0);
    expect((await rows(admin, "select count(*)::int n from public.lead_notes where lead_id=$1", [l.lead_id]))[0].n).toBe(0);
  });
  it("parallel bulk assignments by two admins never deadlock", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push((await ingest(website({ external_id: `bulk-${i}`, full_name: `Bulk Lead ${i}`, mobile: `+9190000${String(10000 + i)}` }))).lead_id);
    const admin2 = await createUser(db, "Admin Two", "ADMIN");
    await Promise.all([
      db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [ids, cA])),
      db.as(admin2, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[...ids].reverse(), cB])),
    ]);
    const owners = await rows(admin, "select distinct assigned_to from public.leads where id = any($1::uuid[])", [ids]);
    expect(owners).toHaveLength(1);   // last writer wins, but never a mix and never a deadlock
  });
});

describe("assignment rules", () => {
  it("round-robin respects availability and activity but NOT daily targets when enabled", async () => {
    await db.as(admin, (c) => c.query(`select public.crm_set_setting('auto_assignment', '{"enabled": true, "last_index": -1}')`));
    const rr1 = await createUser(db, "RR One", "COUNSELLOR", { capacity: 2 });
    const rr2 = await createUser(db, "RR Two", "COUNSELLOR", { capacity: 2 });
    // sideline everyone else
    await db.admin.query("update public.user_profiles set is_available=false where role='COUNSELLOR' and id not in ($1,$2)", [rr1, rr2]);
    const owners: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await ingest(website({ external_id: `rr-${i}`, full_name: `Round Robin ${i}`, mobile: `+9193000${String(10000 + i)}` }));
      owners.push((await rows(admin, "select assigned_to from public.leads where id=$1", [r.lead_id]))[0].assigned_to);
    }
    expect(owners.slice(0, 4).sort()).toEqual([rr1, rr1, rr2, rr2].sort());      // alternates
    expect(owners[4]).toBeTruthy();                                                 // daily targets (2) are informational: the 5th lead is still assigned
    expect([rr1, rr2]).toContain(owners[4]);
    expect(owners.filter((o) => o === rr1).length - owners.filter((o) => o === rr2).length).toBeLessThanOrEqual(1);
    await db.as(admin, (c) => c.query(`select public.crm_set_setting('auto_assignment', '{"enabled": false}')`));
    await db.admin.query("update public.user_profiles set is_available=true where id in ($1,$2)", [cA, cB]);
    const off = await ingest(website({ external_id: "rr-off", full_name: "No Auto", mobile: "+919300099999" }));
    expect((await rows(admin, "select assigned_to from public.leads where id=$1", [off.lead_id]))[0].assigned_to).toBeNull();
  });
  it("bulk distribution spreads leads evenly", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push((await ingest(website({ external_id: `dist-${i}`, full_name: `Dist ${i}`, mobile: `+9192000${String(10000 + i)}` }))).lead_id);
    await db.as(admin, (c) => c.query("select public.crm_distribute_leads($1::uuid[], $2::uuid[])", [ids, [cA, cB]]));
    const r = await rows(admin, "select assigned_to, count(*)::int n from public.leads where id = any($1::uuid[]) group by 1", [ids]);
    expect(r.map((x) => x.n)).toEqual([3, 3]);
  });
});

describe("manual leads, imports, erasure", () => {
  it("manual lead creation, import with a failed row, and consent gate", async () => {
    const m = await db.as(admin, async (c) => (await c.query("select public.crm_create_manual_lead($1::jsonb, $2) r", [JSON.stringify({ full_name: "Walk In", mobile: "9400000001", programme: "BCA", consent: true }), cA])).rows[0].r as any);
    expect(m.is_new).toBe(true);
    expect((await rows(admin, "select acquisition_source, assigned_to from public.leads where id=$1", [m.lead_id]))[0]).toEqual({ acquisition_source: "MANUAL", assigned_to: cA });
    await expect(db.as(admin, (c) => c.query("select public.crm_import_rows($1::jsonb, $2::jsonb)", [JSON.stringify([{ full_name: "A", mobile: "9400000010" }]), JSON.stringify({ consent_confirmed: false })]))).rejects.toThrow(/may be contacted/);
    const rowsIn = [{ full_name: "Expo One", mobile: "9400000011", programme: "B.Pharm" }, { full_name: "Expo Two", mobile: "9400000012" }, { full_name: "", mobile: "not-a-number" }, { full_name: "Walk In", mobile: "9400000001" }];
    const res = await db.as(admin, async (c) => (await c.query("select public.crm_import_rows($1::jsonb, $2::jsonb) r", [JSON.stringify(rowsIn), JSON.stringify({ consent_confirmed: true, file_name: "expo.csv", campaign_name: "Raipur Expo", assign_to: cB })])).rows[0].r as any);
    expect(res).toMatchObject({ total: 4, created: 2, merged: 1, failed: 1 });
    const job = (await rows(admin, "select failed_rows, assigned_to from public.import_jobs"))[0];
    expect(job.failed_rows).toHaveLength(1);
    expect((await rows(admin, "select acquisition_source from public.leads where mobile='+919400000011'"))[0].acquisition_source).toBe("IMPORT");
  });
  it("erasure anonymises the student and removes private content", async () => {
    const l = await ingest(website({ external_id: "sub-erase", full_name: "Erase Me", mobile: "+919500000001", email: "erase@x.com" }));
    await db.as(admin, (c) => c.query("select public.crm_assign_leads($1::uuid[], $2)", [[l.lead_id], cA]));
    await updateLead(cA, { p_lead_id: l.lead_id, p_note: "private details", p_call_outcome: "CONNECTED" });
    await db.as(admin, (c) => c.query("select public.crm_erase_lead($1, 'Student requested deletion')", [l.lead_id]));
    const row = (await db.admin.query("select full_name, mobile, email, deleted_at from public.leads where id=$1", [l.lead_id])).rows[0];
    expect(row.full_name).toBe("Erased student");
    expect(row.mobile).toBeNull();
    expect(row.deleted_at).not.toBeNull();
    expect((await db.admin.query("select count(*)::int n from public.lead_notes where lead_id=$1", [l.lead_id])).rows[0].n).toBe(0);
    expect(await rows(admin, "select 1 from public.leads where id=$1", [l.lead_id])).toHaveLength(0);
  });
});
