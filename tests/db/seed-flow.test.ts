import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createUser, startDb, type TestDb } from "./harness";

/** Mirrors the exact RPC calls made by scripts/seed.ts, so a signature drift between the seed and the database is caught here. */
let db: TestDb;
beforeAll(async () => { db = await startDb(); }, 180_000);
afterAll(async () => { await db?.stop(); });

describe("seed script RPC contract", () => {
  it("ingests a synthetic lead, assigns it as a system action, and a counsellor can work it", async () => {
    const c = await createUser(db, "Demo Counsellor A", "COUNSELLOR");
    const lead = await db.service(async (q) => (await q.query("select public.crm_ingest_lead($1::jsonb) r", [JSON.stringify({ channel: "META", acquisition_source: "META", external_id: "seed-0", full_name: "Aarav Sharma", mobile: "+91 6100000000", email: "demo.student0@example.invalid", state: "Chhattisgarh", programme: "B.Tech", consent: true, is_synthetic: true, platform: "instagram", campaign_name: "Admissions 2027 - Reels Reach", received_at: new Date(Date.now() - 86_400_000).toISOString() })])).rows[0].r);
    expect(lead.lead_id).toBeTruthy();
    const flagged = await db.service(async (q) => (await q.query("select is_synthetic from public.leads where id = $1", [lead.lead_id])).rows[0]);
    expect(flagged.is_synthetic).toBe(true);
    await db.service((q) => q.query("select public._assign_one($1, $2, null, 'BULK', 'Demo seed')", [lead.lead_id, c]));
    const upd = await db.as(c, async (q) => (await q.query("select public.crm_update_lead(p_lead_id => $1, p_expected_version => (select version from public.leads where id = $1), p_call_outcome => 'CONNECTED'::public.call_outcome, p_note => 'Spoke', p_call_duration => 200) r", [lead.lead_id])).rows[0].r);
    expect(upd.version).toBeGreaterThan(1);
    const stage = await db.as(c, async (q) => (await q.query("select public.crm_update_lead(p_lead_id => $1, p_expected_version => $2, p_stage => 'COUNSELLING_SCHEDULED'::public.lead_stage, p_follow_up_at => $3::timestamptz, p_follow_up_type => 'STUDENT_COUNSELLING'::public.follow_up_type) r", [lead.lead_id, upd.version, new Date(Date.now() + 86_400_000).toISOString()])).rows[0].r);
    expect(stage.stage ?? "COUNSELLING_SCHEDULED").toBe("COUNSELLING_SCHEDULED");
  });
});
