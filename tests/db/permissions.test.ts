import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

/**
 * Effective-permission audit, run as real PostgreSQL roles (anon / authenticated / service_role) with PostgREST-style JWT claims,
 * after the COMPLETE migration chain. The harness grants nothing by default, exactly like production.
 */
let db: TestDb;
let admin: string, cA: string, cB: string, leadA: string, leadB: string;

const ingest = (p: Record<string, unknown>) => db.service(async (c) => (await c.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify(p)])).rows[0].r as any);
const lead = (n: number) => ({ channel: "WEBSITE", external_id: `perm-${n}`, full_name: `Student ${n}`, mobile: `+91981230${String(n).padStart(4, "0")}`, consent: true, consent_version: "v2" });
const as = (u: string, sql: string, params: unknown[] = []) => db.as(u, async (c) => (await c.query(sql, params)).rows);
const R = "'2000-01-01'::timestamptz, '2100-01-01'::timestamptz";

// Every function a signed-in browser session may call (and nothing else).
const AUTHENTICATED_ALLOWLIST = [
  "is_admin()", "is_active_user()", "can_access_lead(uuid)",
  "crm_assign_leads(uuid[],uuid,text)", "crm_distribute_leads(uuid[],uuid[])", "crm_update_lead(uuid,integer,lead_stage,call_outcome,integer,text,lead_priority,text,timestamptz,follow_up_type,text,lead_priority,uuid,jsonb)",
  "crm_complete_follow_up(uuid,text)", "crm_reschedule_follow_up(uuid,timestamptz,text)", "crm_cancel_follow_up(uuid,text)",
  "crm_update_application(uuid,jsonb)", "crm_verify_admission(uuid,text,boolean)", "crm_reopen_lead(uuid,lead_stage,text)",
  "crm_mark_notifications_read(uuid[])", "crm_update_my_profile(text,text)", "crm_update_counsellor(uuid,text,text,boolean,boolean,integer)",
  "crm_save_view(text,jsonb,boolean)", "crm_delete_view(uuid)", "crm_set_setting(text,jsonb)", "crm_resolve_duplicate(uuid,text)", "crm_erase_lead(uuid,text)",
  "crm_create_manual_lead(jsonb,uuid)", "crm_import_rows(jsonb,jsonb)", "crm_mark_conversation_read(uuid)",
  "crm_dashboard_stats(timestamptz,timestamptz)", "crm_chart_data(timestamptz,timestamptz)", "crm_source_analytics(timestamptz,timestamptz)",
  "crm_campaign_performance(timestamptz,timestamptz)", "crm_nav_counts()", "crm_team_snapshot()", "crm_team_performance(timestamptz,timestamptz)",
  "_ist_day_start(timestamptz)",
  // 0012 test-data management (scope-aware KPIs, admin-only cleanup / audit)
  "_scope_ok(boolean,text)", "_lead_in_scope(uuid,text)", "crm_dashboard_stats(timestamptz,timestamptz,text)", "crm_chart_data(timestamptz,timestamptz,text)", "crm_source_analytics(timestamptz,timestamptz,text)",
  "crm_campaign_performance(timestamptz,timestamptz,text)", "crm_team_performance(timestamptz,timestamptz,text)", "crm_set_batch_test_flag(uuid,boolean)", "crm_test_cleanup_preview(uuid)",
  "crm_test_cleanup_execute(uuid,text,integer)", "crm_assignment_audit()", "crm_schema_compat()", "crm_import_batches_overview()", "crm_import_cleanup_preview(uuid[])", "crm_import_cleanup_execute(uuid[],text,integer,integer)",
  // 0023 duplicate review (administrator checks inside) and delivery overview
  "crm_website_integration_overview(integer)", "crm_website_requeue(uuid[])", "crm_duplicate_summary(text)", "crm_duplicate_list(text,text,integer,integer)", "crm_repeat_enquiries(text,integer,integer)",
  "crm_duplicate_detail(uuid)", "crm_duplicate_decide(uuid,text,jsonb)",
  // 0015 scope-aware sidebar counts and team snapshot
  "crm_nav_counts(text)", "crm_team_snapshot(text)",
  // 0016 unrestricted distribution
  "crm_lead_delete_preview(uuid[],text)", "crm_lead_delete_execute(uuid[],text,text,boolean,text)",
  "crm_distribute_unassigned_preview(text)", "crm_distribute_unassigned_chunk(uuid[],uuid[],integer)",
  // 0027 social inbox (permission-checked in SQL via _social_conv_for / _require_admin)
  "crm_social_mark_read(uuid)", "crm_social_set_status(uuid,text,text)", "crm_social_assign(uuid,uuid)", "crm_social_add_note(uuid,text)", "crm_social_update_contact(uuid,jsonb)", "crm_social_set_followup(uuid,timestamptz,text)", "crm_social_match_candidates(uuid)", "crm_social_convert_to_lead(uuid,jsonb,uuid)", "crm_social_link_lead(uuid,uuid)", "crm_social_template_save(jsonb)", "crm_social_stats(timestamptz,timestamptz,text)", "crm_social_unread_count(text)", "crm_social_overview()",
  // 0019 application management
  "crm_application_create(uuid,text,jsonb)", "crm_application_save(uuid,jsonb,integer,integer)", "crm_application_submit(uuid,integer)",
  "crm_application_register_document(uuid,text,text,text,text,integer)", "crm_application_document_review(uuid,text,text)", "crm_application_review(uuid,text,jsonb)",
  "crm_application_set_snapshot(uuid,text)", "crm_application_start_new(text,jsonb,jsonb,uuid,boolean)", "crm_application_note_event(uuid,text)", "crm_application_stats(text)", "crm_application_delete_with_lead(uuid,text,text)", "crm_application_lead_request(uuid,text,text)", "crm_application_lead_request_decide(uuid,boolean,text)", "crm_application_lead_request_withdraw(uuid)", "crm_application_delete_preview(uuid)", "crm_application_delete(uuid,text,text)", "crm_application_cancel(uuid,text,text)",
  // 0011 bulk import: every one starts with _require_admin()
  "crm_import_create_batch(jsonb)", "crm_import_stage_raw(uuid,jsonb)", "crm_import_configure(uuid,jsonb)", "crm_import_rows_page(uuid,integer,integer,text,boolean)",
  "crm_import_apply_validation(uuid,jsonb)", "crm_import_finalize_validation(uuid)", "crm_import_process_chunk(uuid,integer)", "crm_import_retry_failed(uuid)",
].sort();

beforeAll(async () => {
  db = await startDb();
  admin = await createUser(db, "Admin One", "ADMIN");
  cA = await createUser(db, "Counsellor A", "COUNSELLOR");
  cB = await createUser(db, "Counsellor B", "COUNSELLOR");
  leadA = (await ingest(lead(1))).lead_id; leadB = (await ingest(lead(2))).lead_id;
  await as(admin, "select public.crm_assign_leads($1::uuid[], $2)", [[leadA], cA]);
  await as(admin, "select public.crm_assign_leads($1::uuid[], $2)", [[leadB], cB]);
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("function privilege inventory (all migrations)", () => {
  const inventory = async () => (await db.admin.query(`
    select p.oid::regprocedure::text as sig, p.proname,
           has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as auth,
           has_function_privilege('service_role', p.oid, 'execute') as svc,
           coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE'), true) as public_exec
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`)).rows as { sig: string; proname: string; anon: boolean; auth: boolean; svc: boolean; public_exec: boolean }[];
  const norm = (s: string) => s.replace(/^public\./, "").replace(/public\./g, "").replace(/timestamp with time zone/g, "timestamptz").replace(/, /g, ",");

  // The ONE reviewed exception (migration 0022): the website has no privileged credential, so its outbox fallback may only ENQUEUE through this single
  // secret-guarded function (Vault secret website_outbox_secret). Anything else executable by anon/PUBLIC still fails this test.
  const ANON_ALLOWED = ["crm_website_outbox_enqueue(text,text,text,jsonb)"];
  it("no function is executable by anon or PUBLIC (except the single reviewed website outbox enqueue)", async () => {
    const bad = (await inventory()).filter((f) => (f.anon || f.public_exec) && !ANON_ALLOWED.includes(norm(f.sig))).map((f) => f.sig);
    expect(bad).toEqual([]);
    const outbox = (await inventory()).find((f) => norm(f.sig) === ANON_ALLOWED[0]);
    if (outbox) { expect(outbox.anon).toBe(true); expect(outbox.public_exec).toBe(false); expect(outbox.auth).toBe(false); expect(outbox.svc).toBe(false); }
  });
  it("authenticated can execute exactly the documented RPC allowlist (minimum privilege, no blanket grants)", async () => {
    const got = (await inventory()).filter((f) => f.auth).map((f) => norm(f.sig)).sort();
    expect(got).toEqual(AUTHENTICATED_ALLOWLIST);
  });
  it("privileged helpers, ingestion, reminders and cron functions are not executable by browsers", async () => {
    const inv = await inventory();
    for (const n of ["_require_admin", "_require_active", "_notify", "_notify_admins", "_audit", "_log_activity", "_assign_one", "_auto_assign", "_ingest_core", "_upsert_campaign", "_refresh_next_follow_up", "crm_ingest_lead", "crm_ingest_whatsapp", "crm_record_whatsapp_outbound", "crm_update_whatsapp_status", "crm_run_reminders", "crm_cron_run", "crm_cron_call", "block_mutation", "set_updated_at"]) {
      const f = inv.filter((x) => x.proname === n);
      expect(f.length, n).toBeGreaterThan(0);
      for (const x of f) expect(x.auth, x.sig).toBe(false);
    }
  });
  it("the service role keeps what server adapters and cron need", async () => {
    const inv = await inventory();
    for (const n of ["crm_ingest_lead", "crm_ingest_whatsapp", "crm_run_reminders", "crm_cron_run", "crm_cron_call", "_assign_one", "_log_activity", "_refresh_next_follow_up", "crm_dashboard_stats"]) {
      for (const x of inv.filter((y) => y.proname === n)) expect(x.svc, x.sig).toBe(true);
    }
  });
});

describe("administrator (authenticated JWT, role ADMIN)", () => {
  it("dashboard statistics, charts, source and campaign reports, nav counts", async () => {
    expect((await as(admin, `select public.crm_dashboard_stats(${R}) s`))[0].s.total_unique).toBe(2);
    expect((await as(admin, `select public.crm_chart_data(${R}) s`))[0].s).toBeTruthy();
    expect(Array.isArray((await as(admin, `select public.crm_source_analytics(${R}) s`))[0].s)).toBe(true);
    expect(Array.isArray((await as(admin, `select public.crm_campaign_performance(${R}) s`))[0].s)).toBe(true);
    expect((await as(admin, "select public.crm_nav_counts() s"))[0].s).toBeTruthy();
  });
  it("team snapshot and team performance (admin-only)", async () => {
    expect(Array.isArray((await as(admin, "select public.crm_team_snapshot() s"))[0].s)).toBe(true);
    expect(Array.isArray((await as(admin, `select public.crm_team_performance(${R}) s`))[0].s)).toBe(true);
  });
  it("assignment, manual lead creation, notifications, duplicate review", async () => {
    expect((await as(admin, "select public.crm_assign_leads($1::uuid[], $2) n", [[leadA], cB]))[0].n).toBe(1);
    await as(admin, "select public.crm_assign_leads($1::uuid[], $2)", [[leadA], cA]);
    const m = (await as(admin, `select public.crm_create_manual_lead('{"full_name":"Walk In","mobile":"+919800000099","consent":true}'::jsonb, $1) r`, [cA]))[0].r;
    expect(m.is_new).toBe(true);
    await as(admin, "select public.crm_mark_notifications_read(null)");
    await expect(as(admin, "select public.crm_resolve_duplicate($1, 'IGNORE')", [leadA])).rejects.not.toThrow(/permission denied for function/);
  });
});

describe("counsellor (authenticated JWT, role COUNSELLOR)", () => {
  it("sees dashboard figures, charts, reports and nav counts for OWN leads only (RLS through invoker functions)", async () => {
    expect((await as(cA, `select public.crm_dashboard_stats(${R}) s`))[0].s.total_unique).toBe(2);   // own lead + the manual lead assigned above
    expect((await as(cB, `select public.crm_dashboard_stats(${R}) s`))[0].s.total_unique).toBe(1);
    expect((await as(cA, `select public.crm_chart_data(${R}) s`))[0].s).toBeTruthy();
    await as(cA, `select public.crm_source_analytics(${R})`);
    await as(cA, `select public.crm_campaign_performance(${R})`);
    expect((await as(cA, "select public.crm_nav_counts() s"))[0].s).toBeTruthy();
  });
  it("cannot read full team information", async () => {
    await expect(as(cA, "select public.crm_team_snapshot()")).rejects.toThrow(/Administrator permission/);
    await expect(as(cA, `select public.crm_team_performance(${R})`)).rejects.toThrow(/Administrator permission/);
  });
  it("manages own work: status update, follow-up, application, notifications, profile", async () => {
    const v = (await as(cA, "select version from public.leads where id=$1", [leadA]))[0].version;
    const at = new Date(Date.now() + 5 * 3600_000).toISOString();
    const r = (await as(cA, "select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, p_call_outcome => 'CALLBACK_REQUESTED'::public.call_outcome, p_follow_up_at => $3::timestamptz) r", [leadA, v, at]))[0].r;
    expect(r.follow_up_id).toBeTruthy();
    await as(cA, "select public.crm_reschedule_follow_up($1, $2::timestamptz, 'busy')", [r.follow_up_id, new Date(Date.now() + 8 * 3600_000).toISOString()]);
    await as(cA, "select public.crm_complete_follow_up($1, 'done')", [r.follow_up_id]);
    await as(cA, "select public.crm_update_application($1, '{}'::jsonb)", [leadA]).catch((e) => { expect(String(e.message)).not.toMatch(/permission denied for function/); });
    await as(cA, "select public.crm_mark_notifications_read(null)");
    await as(cA, "select public.crm_update_my_profile('Counsellor A', null)");
  });
  it("cannot touch another counsellor's lead or admin-only actions", async () => {
    await expect(as(cA, "select public.crm_update_lead(p_lead_id => $1, p_stage => 'CONTACTED'::public.lead_stage)", [leadB])).rejects.toThrow(/access denied/);
    await expect(as(cA, "select public.crm_update_application($1, '{}'::jsonb)", [leadB])).rejects.toThrow();
    for (const sql of ["select public.crm_create_manual_lead('{}'::jsonb, null)", "select public.crm_set_setting('x','1'::jsonb)", "select public.crm_erase_lead(gen_random_uuid(), 'x')"]) {
      await expect(as(cA, sql), sql).rejects.toThrow(/Administrator permission/);
    }
    expect(await as(cA, "select id from public.leads where id=$1", [leadB])).toHaveLength(0);
  });
  it("cannot call service-role, helper or maintenance functions", async () => {
    for (const sql of ["select public.crm_ingest_lead('{}'::jsonb)", "select public._ingest_core('{}'::jsonb, null, false)", "select public.crm_run_reminders('all')", "select public.crm_cron_run('upcoming')", "select public.crm_cron_call('x','/api/cron/x')", "select public._require_admin()", "select public._audit(null,'a','b','c','{}')"]) {
      await expect(as(cA, sql), sql).rejects.toThrow(/permission denied for function/);
    }
  });
});

describe("anonymous access", () => {
  it("cannot execute any RPC or read any table", async () => {
    for (const sql of [`select public.crm_dashboard_stats(${R})`, "select public.crm_nav_counts()", "select public.crm_team_performance('2000-01-01','2100-01-01')", "select public.is_admin()", "select public.crm_ingest_lead('{}'::jsonb)"]) {
      await expect(db.anon(async (c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    for (const t of ["leads", "user_profiles", "notifications", "cron_job_runs", "webhook_events"]) {
      await expect(db.anon(async (c) => c.query(`select 1 from public.${t}`)), t).rejects.toThrow(/permission denied/);
    }
  });
});

describe("migration 0008 is safe on a database that already has the four manual grants", () => {
  it("re-applying it (and the manual grants) changes nothing and succeeds", async () => {
    const fs = await import("node:fs"), path = await import("node:path");
    const sql = fs.readFileSync(path.resolve(__dirname, "../../supabase/migrations/0008_fix_function_permissions.sql"), "utf8");
    await db.admin.query("grant execute on function public.crm_dashboard_stats(timestamptz, timestamptz), public.crm_chart_data(timestamptz, timestamptz), public._ist_day_start(timestamptz), public.crm_team_performance(timestamptz, timestamptz) to authenticated");
    await db.admin.query(sql); await db.admin.query(sql);
    await expect(as(cA, `select public.crm_team_performance(${R})`)).rejects.toThrow(/Administrator permission/);
    expect((await as(admin, `select public.crm_dashboard_stats(${R}) s`))[0].s.total_unique).toBe(3);
  });
});
