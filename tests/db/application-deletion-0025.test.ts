import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigration, createUser, startDb, type TestDb } from "./harness";

/** 0025 — secure application deletion / cancellation, stage recalculation, permanent Lead ID. Real PostgREST-free database tests: every rule is enforced in SQL. */
let db: TestDb, admin: string, ana: string, ben: string;
const adm = (q: string, p: unknown[] = []) => db.admin.query(q, p).then((r) => r.rows);
const as = (u: string, q: string, p: unknown[] = []) => db.as(u, async (c) => (await c.query(q, p)).rows);
const svc = (q: string, p: unknown[] = []) => db.service(async (c) => (await c.query(q, p)).rows);
let seq = 0;
const mk = async (o: { test?: boolean; to?: string } = {}) => {
  const r = (await as(admin, "select public.crm_create_manual_lead($1::jsonb,$2) r", [JSON.stringify({ full_name: `Student ${++seq}`, mobile: `9${String(820000000 + seq).padStart(9, "0")}`, programme: "B.Tech" }), o.to ?? null]))[0].r;
  if (o.test) await adm("update public.leads set is_synthetic = true where id=$1", [r.lead_id]);
  return r.lead_id as string;
};
const create = async (u: string, lead: string, method = "ONLINE") => (await as(u, "select public.crm_application_create($1,$2,'{}'::jsonb) r", [lead, method]))[0].r as { id: string; reference_number: string };
const stageTo = (u: string, lead: string, st: string) => as(u, "select public.crm_update_lead(p_lead_id => $1, p_stage => $2::public.lead_stage) r", [lead, st]);
const lead = async (id: string) => (await adm("select * from public.leads where id=$1", [id]))[0];
const del = (u: string, app: string, ref: string | null, reason: string | null = null) => as(u, "select public.crm_application_delete($1,$2,$3) r", [app, reason, ref]).then((r) => r[0].r);
const cancel = (u: string, app: string, ref: string | null, reason: string | null) => as(u, "select public.crm_application_cancel($1,$2,$3) r", [app, reason, ref]).then((r) => r[0].r);
const preview = (u: string, app: string) => as(u, "select public.crm_application_delete_preview($1) r", [app]).then((r) => r[0].r);
const submit = async (u: string, id: string) => {
  await as(u, "select public.crm_application_save($1,$2::jsonb,100) r", [id, JSON.stringify({ full_name: "A", mobile: "9876543210", programme_applied: "B.Tech", declaration_confirmed: true })]);
  return as(u, "select public.crm_application_submit($1,100) r", [id]);
};
const addDoc = (u: string, app: string, kind = "PHOTO") => as(u, "select public.crm_application_register_document($1,$2,$3,'photo.jpg','image/jpeg',1000) r", [app, kind, `${app}/${kind}-${Math.random().toString(36).slice(2)}.jpg`]);
const exists = async (id: string) => (await adm("select count(*)::int n from public.applications where id=$1", [id]))[0].n === 1;
const fail = (p: Promise<unknown>, re: RegExp) => expect(p).rejects.toThrow(re);

beforeAll(async () => {
  db = await startDb(); admin = await createUser(db, "Admin One", "ADMIN");
  ana = await createUser(db, "Ana", "COUNSELLOR", { capacity: 50 }); ben = await createUser(db, "Ben", "COUNSELLOR", { capacity: 50 });
}, 180_000);
afterAll(async () => { await db?.stop(); });

describe("migration", () => {
  it("is re-runnable and leaves existing data alone", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    await applyMigration(db, "0025");
    expect(await exists(a.id)).toBe(true);
  });
  it("deletion helpers are not callable by API roles; the clean-up queue is service-role only", async () => {
    for (const f of ["_application_assess(uuid,uuid,boolean)", "_application_release_lead(uuid,uuid,uuid,text)", "_lead_stage_without_application(uuid,uuid)"]) {
      const r = (await adm("select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('anon', $1, 'execute') n", [`public.${f}`]))[0];
      expect(r.a, f).toBe(false); expect(r.n, f).toBe(false);
    }
    for (const f of ["crm_application_delete(uuid,text,text)", "crm_application_cancel(uuid,text,text)", "crm_application_delete_preview(uuid)"]) {
      const r = (await adm("select has_function_privilege('authenticated', $1, 'execute') a, has_function_privilege('anon', $1, 'execute') n", [`public.${f}`]))[0];
      expect(r.a, f).toBe(true); expect(r.n, f).toBe(false);
    }
    expect((await adm("select has_function_privilege('service_role','public.crm_storage_cleanup_claim(integer)','execute') s, has_function_privilege('authenticated','public.crm_storage_cleanup_claim(integer)','execute') a"))[0]).toEqual({ s: true, a: false });
    await fail(as(ana, "select * from public.storage_cleanup_queue"), /permission denied/);
    await fail(as(ana, "select public.crm_storage_cleanup_claim(5)"), /permission denied/);
  });
});

describe("1–2. eligible drafts", () => {
  it("an administrator deletes a counsellor-created draft; the lead, its history and its Lead ID survive; everything is audited and the files are queued", async () => {
    const l = await mk({ to: ana }); const before = await lead(l);
    await as(ana, "select public.crm_update_lead(p_lead_id => $1, p_note => 'called the parent') r", [l]);
    const a = await create(ana, l); await addDoc(ana, a.id); await addDoc(ana, a.id, "CLASS10");
    const pv = await preview(admin, a.id);
    expect(pv).toMatchObject({ verdict: "DELETE", can_act: true, reason_required: false, lead_code: before.lead_code, reference_number: a.reference_number, document_count: 2, status: "DRAFT" });
    expect(pv.consequences.join(" ")).toMatch(/NOT affected/);
    await fail(del(admin, a.id, "SRU-APP-WRONG"), /does not match/);
    expect(await exists(a.id)).toBe(true);
    const r = await del(admin, a.id, a.reference_number, "duplicate form started by mistake");
    expect(r).toMatchObject({ action: "DELETED", lead_code: before.lead_code, files_queued: 2 });
    expect(await exists(a.id)).toBe(false);
    const after = await lead(l);
    expect(after.lead_code).toBe(before.lead_code); expect(after.full_name).toBe(before.full_name); expect(after.assigned_to).toBe(ana); expect(after.deleted_at).toBeNull();
    expect((await adm("select count(*)::int n from public.lead_notes where lead_id=$1", [l]))[0].n).toBeGreaterThan(0);
    expect((await adm("select count(*)::int n from public.lead_enquiries where lead_id=$1", [l]))[0].n).toBeGreaterThan(0);
    const reg = (await adm("select * from public.application_deletions where application_id=$1", [a.id]))[0];
    expect(reg).toMatchObject({ reference_number: a.reference_number, lead_code: before.lead_code, status_at_deletion: "DRAFT", reason: "duplicate form started by mistake", document_count: 2, deleted_by: admin });
    expect(reg.history.length).toBeGreaterThan(0);
    const au = (await adm("select * from public.audit_logs where action='APPLICATION_DELETED' and entity_id=$1", [a.id]))[0];
    expect(au.actor_id).toBe(admin); expect(JSON.stringify(au.details)).not.toMatch(/Student \d/);
    expect((await adm("select count(*)::int n from public.storage_cleanup_queue where application_ref=$1 and completed_at is null", [a.reference_number]))[0].n).toBe(2);
    expect((await adm("select count(*)::int n from public.application_documents where application_id=$1", [a.id]))[0].n).toBe(0);
    // the assignee is told; the registry and audit are append-only
    expect((await adm("select count(*)::int n from public.notifications where user_id=$1 and kind='APPLICATION_DELETED'", [ana]))[0].n).toBe(1);
    await fail(adm("delete from public.application_deletions where application_id=$1", [a.id]), /append-only/);
  });
  it("a counsellor deletes their own draft (optional reason); the application number is never reused", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    expect(await preview(ana, a.id)).toMatchObject({ verdict: "DELETE", can_act: true });
    await del(ana, a.id, a.reference_number);
    expect(await exists(a.id)).toBe(false);
    const a2 = await create(ana, l);
    expect(a2.reference_number).not.toBe(a.reference_number);
    expect(Number(a2.reference_number.slice(-6))).toBeGreaterThan(Number(a.reference_number.slice(-6)));
  });
  it("a counsellor may delete an unused offline record but not one that already has documents; an administrator may", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l, "OFFLINE");
    expect(await preview(ana, a.id)).toMatchObject({ verdict: "DELETE", can_act: true, status: "AWAITING_FORM" });
    await del(ana, a.id, a.reference_number); expect(await exists(a.id)).toBe(false);
    const l2 = await mk({ to: ana }); const b = await create(ana, l2, "OFFLINE"); await addDoc(admin, b.id, "ID_PROOF");
    const pv = await preview(ana, b.id); expect(pv.can_act).toBe(false); expect(pv.block_reason).toMatch(/administrator/);
    await fail(del(ana, b.id, b.reference_number), /Ask an administrator/); expect(await exists(b.id)).toBe(true);
    await del(admin, b.id, b.reference_number); expect(await exists(b.id)).toBe(false);
  });
});

describe("3. ownership", () => {
  it("a counsellor cannot see, preview, delete or cancel another counsellor's application", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    await fail(preview(ben, a.id), /not found or access denied/); await fail(del(ben, a.id, a.reference_number), /not found or access denied/);
    await fail(cancel(ben, a.id, a.reference_number, "not allowed at all"), /Administrator|permission|denied/i);
    expect(await exists(a.id)).toBe(true);
  });
  it("a counsellor cannot delete a draft that an administrator created, nor one on a lead that was reassigned away", async () => {
    const l = await mk({ to: ana }); const a = await create(admin, l);
    const pv = await preview(ana, a.id); expect(pv.can_act).toBe(false);
    await fail(del(ana, a.id, a.reference_number), /only applications you created/);
    const l2 = await mk({ to: ana }); const b = await create(ana, l2);
    await as(admin, "select public.crm_assign_leads($1::uuid[], $2, 'moved')", [[l2], ben]);
    await fail(del(ana, b.id, b.reference_number), /not found or access denied/);
    expect((await lead(l2)).lead_code).toMatch(/^SRU27-\d{6}$/);
  });
  it("anonymous callers and direct table deletes are refused", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    await expect(db.anon((c) => c.query("select public.crm_application_delete($1,null,$2)", [a.id, a.reference_number]))).rejects.toThrow(/permission denied/);
    await fail(as(ana, "delete from public.applications where id=$1", [a.id]), /permission denied/);
    await fail(as(admin, "delete from public.applications where id=$1", [a.id]), /permission denied/);
    expect(await exists(a.id)).toBe(true);
  });
});

describe("4. submitted applications use the cancellation workflow", () => {
  it("cannot be deleted; an administrator cancels with a mandatory reason; documents and snapshot stay; the stage returns to where it really was", async () => {
    const l = await mk({ to: ana });
    await stageTo(admin, l, "CONTACTED"); await stageTo(admin, l, "INTERESTED");
    const a = await create(ana, l); await addDoc(ana, a.id); await submit(ana, a.id);
    expect((await lead(l)).stage).toBe("APPLICATION_SUBMITTED");
    const pv = await preview(admin, a.id);
    expect(pv).toMatchObject({ verdict: "CANCEL", can_act: true, reason_required: true, lead_stage: "APPLICATION_SUBMITTED", lead_stage_after: "INTERESTED" });
    await fail(del(admin, a.id, a.reference_number), /Cancel it instead/); await fail(del(ana, a.id, a.reference_number), /Cancel it instead|Ask an administrator|submitted/);
    expect((await preview(ana, a.id)).can_act).toBe(false);
    await fail(cancel(ana, a.id, a.reference_number, "counsellor trying to cancel"), /Administrator|permission/i);
    await fail(cancel(admin, a.id, a.reference_number, null), /reason of at least 10/); await fail(cancel(admin, a.id, a.reference_number, "short"), /reason of at least 10/);
    await fail(cancel(admin, a.id, "SRU-APP-0", "student requested withdrawal"), /does not match/);
    const r = await cancel(admin, a.id, a.reference_number, "Student requested withdrawal (call on 21 Dec)");
    expect(r).toMatchObject({ action: "CANCELLED", stage_before: "APPLICATION_SUBMITTED", stage_after: "INTERESTED" });
    const row = (await adm("select * from public.applications where id=$1", [a.id]))[0];
    expect(row).toMatchObject({ app_status: "WITHDRAWN", cancelled_by: admin, cancellation_reason: "Student requested withdrawal (call on 21 Dec)" });
    expect(row.submitted_data).not.toBeNull(); expect(row.reference_number).toBe(a.reference_number);
    expect((await adm("select count(*)::int n from public.application_documents where application_id=$1", [a.id]))[0].n).toBe(1);
    const lr = await lead(l); expect(lr.stage).toBe("INTERESTED"); expect(lr.application_status).toBe("NOT_STARTED"); expect(lr.application_submitted_at).not.toBeNull();   // historical milestone kept
    expect((await adm("select count(*)::int n from public.application_history where application_id=$1 and event='CANCELLED'", [a.id]))[0].n).toBe(1);
    expect((await adm("select details from public.audit_logs where action='APPLICATION_CANCELLED' and entity_id=$1", [a.id]))[0].details.reason).toMatch(/Student requested/);
    expect((await adm("select count(*)::int n from public.lead_status_history where lead_id=$1 and reason='APPLICATION_REMOVED'", [l]))[0].n).toBe(1);
    await fail(cancel(admin, a.id, a.reference_number, "second cancellation attempt"), /already been cancelled/);
    expect((await preview(admin, a.id)).verdict).toBe("CANCELLED");
  });
  it("the old review WITHDRAW action can no longer bypass the workflow", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l); await submit(ana, a.id);
    await fail(as(admin, "select public.crm_application_review($1,'WITHDRAW','{}'::jsonb)", [a.id]), /Use Cancel application/);
    await fail(adm("update public.applications set app_status='WITHDRAWN' where id=$1", [a.id]), /Use Cancel application/);
    expect((await adm("select app_status from public.applications where id=$1", [a.id]))[0].app_status).toBe("SUBMITTED");
  });
  it("an approved application can be cancelled by an administrator with a reason", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l); await submit(ana, a.id);
    await as(admin, "select public.crm_application_review($1,'UPDATE',$2::jsonb)", [a.id, JSON.stringify({ document_status: "VERIFIED", eligibility_status: "VERIFIED" })]);
    await as(admin, "select public.crm_application_review($1,'APPROVE','{}'::jsonb)", [a.id]);
    expect((await preview(admin, a.id)).verdict).toBe("CANCEL");
    await cancel(admin, a.id, a.reference_number, "approved in error — wrong programme"); expect((await adm("select app_status from public.applications where id=$1", [a.id]))[0].app_status).toBe("WITHDRAWN");
  });
});

describe("5–6. protected records", () => {
  it("any recorded, pending, verified or rejected payment/fee state protects the application from deletion and cancellation, for everyone", async () => {
    for (const fee of ["PENDING", "VERIFIED", "REJECTED"]) {
      const l = await mk({ to: ana }); const a = await create(ana, l);
      await adm("update public.applications set fee_status=$2 where id=$1", [a.id, fee]);
      const pv = await preview(admin, a.id); expect(pv).toMatchObject({ verdict: "PROTECTED", can_act: false }); expect(pv.block_reason).toMatch(/payment/);
      await fail(del(admin, a.id, a.reference_number), /protected/); await fail(del(ana, a.id, a.reference_number), /protected/);
      await fail(cancel(admin, a.id, a.reference_number, "trying to cancel a paid one"), /protected/);
      expect(await exists(a.id)).toBe(true);
    }
    const l = await mk({ to: ana }); const a = await create(ana, l); await adm("update public.applications set payment_reference='UTR123456' where id=$1", [a.id]);
    expect((await preview(admin, a.id)).verdict).toBe("PROTECTED");
  });
  it("a submitted application with a payment is protected too", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l); await submit(ana, a.id);
    await adm("update public.applications set fee_status='VERIFIED' where id=$1", [a.id]);
    await fail(cancel(admin, a.id, a.reference_number, "should be refused here"), /protected/);
  });
  it("an admission record (pending, verified or revoked), a confirmed admission, or an admission-processing stage protects it", async () => {
    const l1 = await mk({ to: ana }); const a1 = await create(ana, l1); await adm("insert into public.admissions (lead_id, status) values ($1,'PENDING')", [l1]);
    expect((await preview(admin, a1.id)).protection_reasons.join(" ")).toMatch(/admission record/);
    await fail(del(admin, a1.id, a1.reference_number), /protected/);
    const l2 = await mk({ to: ana }); const a2 = await create(ana, l2); await adm("update public.leads set stage='ADMISSION_CONFIRMED', admission_confirmed_at=now() where id=$1", [l2]);
    await fail(del(admin, a2.id, a2.reference_number), /protected/); await fail(cancel(admin, a2.id, a2.reference_number, "confirmed admission attempt"), /protected/);
    const l3 = await mk({ to: ana }); const a3 = await create(ana, l3); await adm("update public.leads set stage='ADMISSION_PROCESSING' where id=$1", [l3]);
    await fail(del(admin, a3.id, a3.reference_number), /protected/);
    for (const a of [a1, a2, a3]) expect(await exists(a.id)).toBe(true);
  });
});

describe("7–8. stage recalculation and the permanent Lead ID", () => {
  it("returns to the real earlier stage (not New Lead) and leaves unrelated stages and milestones alone", async () => {
    const l = await mk({ to: ana });
    await stageTo(admin, l, "CONTACTED"); await stageTo(admin, l, "INTERESTED"); await stageTo(admin, l, "QUALIFIED");
    const a = await create(ana, l); expect((await lead(l)).stage).toBe("APPLICATION_STARTED");
    await del(ana, a.id, a.reference_number);
    const r = await lead(l); expect(r.stage).toBe("QUALIFIED"); expect(r.application_status).toBe("NOT_STARTED"); expect(r.first_qualified_at).not.toBeNull();
    const h = await adm("select previous_stage, new_stage, changed_by from public.lead_status_history where lead_id=$1 and reason='APPLICATION_REMOVED'", [l]);
    expect(h).toEqual([{ previous_stage: "APPLICATION_STARTED", new_stage: "QUALIFIED", changed_by: ana }]);
    // a lead a counsellor has since closed is not dragged back into the funnel
    const l2 = await mk({ to: ana }); const b = await create(ana, l2); await adm("update public.leads set stage='NOT_INTERESTED' where id=$1", [l2]);
    await del(admin, b.id, b.reference_number); expect((await lead(l2)).stage).toBe("NOT_INTERESTED");
    // a brand-new lead with no history goes back to New Lead
    const l3 = await mk({ to: ana }); const c = await create(ana, l3); await del(ana, c.id, c.reference_number); expect((await lead(l3)).stage).toBe("NEW_LEAD");
  });
  it("offline applications never moved the lead, so deleting one leaves its stage untouched", async () => {
    const l = await mk({ to: ana }); await stageTo(admin, l, "CONTACTED");
    const a = await create(ana, l, "OFFLINE"); expect((await lead(l)).stage).toBe("CONTACTED");
    await del(ana, a.id, a.reference_number); expect((await lead(l)).stage).toBe("CONTACTED");
  });
  it("the Lead ID cannot be changed by anyone and survives reassignment, application creation, stage changes and deletion", async () => {
    const l = await mk({ to: ana }); const code = (await lead(l)).lead_code;
    await as(admin, "select public.crm_assign_leads($1::uuid[], $2, 'rebalance')", [[l], ben]);
    const a = await create(ben, l); await stageTo(ben, l, "INTERESTED"); await del(ben, a.id, a.reference_number);
    expect((await lead(l)).lead_code).toBe(code);
    await fail(adm("update public.leads set lead_code='SRU27-999999' where id=$1", [l]), /permanent/);
    await fail(as(admin, "update public.leads set lead_code='X' where id=$1", [l]), /permission denied|permanent/);
    // admins and counsellors read exactly the same Lead ID
    expect((await as(admin, "select lead_code from public.leads where id=$1", [l]))[0].lead_code).toBe(code);
    expect((await as(ben, "select lead_code from public.leads where id=$1", [l]))[0].lead_code).toBe(code);
  });
  it("the application number is immutable", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l);
    await fail(adm("update public.applications set reference_number='SRU-APP-2027-999999' where id=$1", [a.id]), /permanent/);
  });
});

describe("9. statistics, scope and storage", () => {
  it("application statistics follow deletion and cancellation; test data never leaks into production figures", async () => {
    const stats = async (u: string, scope = "PRODUCTION") => (await as(u, "select public.crm_application_stats($1) r", [scope]))[0].r;
    const s0 = await stats(admin), c0 = await stats(ana), b0 = await stats(ben);
    const l = await mk({ to: ana }); const a = await create(ana, l);
    const lt = await mk({ to: ana, test: true }); const t = await create(ana, lt);
    expect((await stats(admin)).drafts).toBe(s0.drafts + 1); expect((await stats(ana)).drafts).toBe(c0.drafts + 1); expect((await stats(ben)).drafts).toBe(b0.drafts);
    await del(ana, t.id, t.reference_number);                                                       // deleting a TEST application changes no production figure
    expect((await stats(admin)).drafts).toBe(s0.drafts + 1);
    await del(ana, a.id, a.reference_number);
    expect((await stats(admin)).drafts).toBe(s0.drafts); expect((await stats(ana)).drafts).toBe(c0.drafts);
    const l2 = await mk({ to: ana }); const b = await create(ana, l2); await submit(ana, b.id);
    const s1 = await stats(admin); await cancel(admin, b.id, b.reference_number, "cancelled for the statistics test");
    const s2 = await stats(admin); expect(s2.total_submitted).toBe(s1.total_submitted - 1); expect(s2.cancelled).toBe(s1.cancelled + 1);
  });
  it("storage clean-up: service role claims, completes and retries; clients cannot touch the queue", async () => {
    const l = await mk({ to: ana }); const a = await create(ana, l); await addDoc(ana, a.id); await addDoc(ana, a.id, "CLASS12");
    await del(ana, a.id, a.reference_number);
    const claimed = await svc("select * from public.crm_storage_cleanup_claim(50)");
    const mine = claimed.filter((c) => String(c.path).startsWith(a.id + "/")); expect(mine).toHaveLength(2);
    expect(await svc("select * from public.crm_storage_cleanup_claim(50)")).toHaveLength(0);                       // claimed rows are not handed out twice
    await svc("select public.crm_storage_cleanup_fail($1,'network <b>error</b> sk-secret')", [mine[0].id]);
    expect((await adm("select last_error from public.storage_cleanup_queue where id=$1", [mine[0].id]))[0].last_error).not.toMatch(/[<>]/);
    await svc("select public.crm_storage_cleanup_done($1::uuid[])", [[mine[1].id]]);
    expect((await adm("select count(*)::int n from public.storage_cleanup_queue where application_ref=$1 and completed_at is null", [a.reference_number]))[0].n).toBe(1);
  });
  it("only administrators read the deletion register; counsellors see nothing", async () => {
    expect((await as(admin, "select count(*)::int n from public.application_deletions"))[0].n).toBeGreaterThan(0);
    expect((await as(ana, "select count(*)::int n from public.application_deletions"))[0].n).toBe(0);
  });
});
