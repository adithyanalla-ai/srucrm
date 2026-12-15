/**
 * DEVELOPMENT / DEMO ONLY — creates 150 clearly synthetic leads and 3 synthetic counsellors.
 *
 *   SEED_PASSWORD='…' npm run seed -- --yes
 *
 * Safety:
 *  - refuses to run when NODE_ENV / VERCEL_ENV / CRM_ENV is "production"
 *  - refuses to run if the database already holds any non-synthetic lead
 *  - every seeded lead has is_synthetic = true, example.invalid e-mail addresses and non-callable placeholder mobiles
 *  - never creates an administrator (use `npm run create-admin`)
 * Leads are created through the same ingestion function as real channels, and pipeline activity is performed
 * AS the seeded counsellors through the real workflow function, so history, milestones and RLS are all exercised.
 */
import { createClient } from "@supabase/supabase-js";

const env = (k: string) => process.env[k] ?? "";
const prod = [env("NODE_ENV"), env("VERCEL_ENV"), env("CRM_ENV")].some((v) => v.toLowerCase() === "production");
if (prod) { console.error("Refusing to seed: this looks like a production environment."); process.exit(1); }
if (!process.argv.includes("--yes")) { console.error("Add --yes to confirm you want to insert SYNTHETIC demo data into the database in .env."); process.exit(1); }
const url = env("NEXT_PUBLIC_SUPABASE_URL"), anon = env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), service = env("SUPABASE_SERVICE_ROLE_KEY"), password = env("SEED_PASSWORD");
if (!url || !anon || !service) { console.error("Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY."); process.exit(1); }
if (password.length < 12) { console.error("Set SEED_PASSWORD (12+ characters). It becomes the password of the 3 synthetic counsellors."); process.exit(1); }

const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
let s = 20270101; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);       // deterministic
const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
const FIRST = ["Aarav", "Vivaan", "Aditya", "Ishaan", "Rohan", "Karan", "Ananya", "Diya", "Isha", "Kavya", "Meera", "Neha", "Priya", "Riya", "Sneha", "Tanvi", "Yash", "Arjun", "Pooja", "Simran"];
const LAST = ["Sharma", "Verma", "Yadav", "Sahu", "Patel", "Singh", "Thakur", "Tiwari", "Chandra", "Dewangan", "Mishra", "Nayak", "Gupta", "Kashyap"];
const PROGS = ["B.Tech", "BCA", "B.Pharm", "M.Tech", "MCA", "D.Pharm", "B.Ed", "Yoga (UG)", "B.Optom"];
const STATES = ["Chhattisgarh", "Chhattisgarh", "Chhattisgarh", "Madhya Pradesh", "Odisha", "Maharashtra", "Jharkhand", "Bihar"];
const DISTRICTS: Record<string, string[]> = { Chhattisgarh: ["Raipur", "Durg", "Bilaspur", "Korba", "Rajnandgaon"], "Madhya Pradesh": ["Bhopal", "Jabalpur"], Odisha: ["Bhubaneswar", "Sambalpur"], Maharashtra: ["Nagpur", "Pune"], Jharkhand: ["Ranchi"], Bihar: ["Patna"] };
const CAMPS = ["Admissions 2027 - B.Tech Leads", "Admissions 2027 - Pharmacy Awareness", "Admissions 2027 - Reels Reach", "Scholarship Drive 2027"];

async function main() {
  const real = await admin.from("leads").select("id", { count: "exact", head: true }).eq("is_synthetic", false).is("deleted_at", null);
  if (real.error) throw real.error;
  if ((real.count ?? 0) > 0) { console.error(`Refusing to seed: the database already contains ${real.count} real (non-synthetic) lead(s).`); process.exit(1); }

  const team: { id: string; email: string }[] = [];
  for (const [i, name] of ["Demo Counsellor A", "Demo Counsellor B", "Demo Counsellor C"].entries()) {
    const email = `demo.counsellor${i + 1}@example.invalid`;
    const found = (await admin.from("user_profiles").select("id").eq("email", email).maybeSingle()).data;
    let id = found?.id as string | undefined;
    if (!id) {
      const c = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } });
      if (c.error || !c.data.user) throw c.error ?? new Error("createUser failed");
      id = c.data.user.id;
      const p = await admin.from("user_profiles").insert({ id, full_name: name, email, role: "COUNSELLOR", daily_capacity: 60 });
      if (p.error) throw p.error;
    }
    team.push({ id, email });
  }

  const ids: string[] = [];
  for (let n = 0; n < 150; n++) {
    const state = pick(STATES), name = `${pick(FIRST)} ${pick(LAST)}`, r = rnd();
    const channel = r < 0.42 ? "META" : r < 0.72 ? "WEBSITE" : r < 0.84 ? "WHATSAPP" : r < 0.94 ? "MANUAL" : "IMPORT";
    const mobile = `+91 6${String(100000000 + n * 7919).slice(0, 9)}`;                       // placeholder numbers, not intended to be dialled
    const out = await admin.rpc("crm_ingest_lead", { p: {
      channel, acquisition_source: channel, external_id: `seed-${n}`, full_name: name, mobile, email: `demo.student${n}@example.invalid`, state, district: pick(DISTRICTS[state]),
      qualification: "12th (PCM)", programme: pick(PROGS), preferred_language: pick(["English", "Hindi"]), consent: true, consent_text: "Synthetic demo record", is_synthetic: true,
      ...(channel === "META" ? { platform: pick(["facebook", "instagram"]), campaign_name: pick(CAMPS), adset_name: "Demo ad set", ad_name: "Demo creative", form_id: "demo-form" } : {}),
      ...(channel === "WEBSITE" ? { campaign_name: rnd() < 0.3 ? pick(CAMPS) : "", enquiry_type: "admission_enquiry", utm_source: rnd() < 0.3 ? "facebook" : "" } : {}),
      received_at: new Date(Date.now() - Math.floor(rnd() * 28 * 86_400_000)).toISOString(),
    } });
    if (out.error) throw out.error; ids.push(out.data.lead_id);
  }

  // leave ~15% unassigned so the assignment queue has real work
  const toAssign = ids.filter((_, i) => i % 7 !== 0);
  for (const [i, id] of toAssign.entries()) { const a = await admin.rpc("_assign_one", { p_lead: id, p_counsellor: team[i % 3].id, p_actor: null, p_method: "BULK", p_reason: "Demo seed" }); if (a.error) throw a.error; }

  // counsellors work their leads through the real workflow function
  const flow = ["CONTACTED", "INTERESTED", "QUALIFIED", "COUNSELLING_SCHEDULED", "APPLICATION_STARTED"] as const;
  for (const t of team) {
    const sb = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
    const si = await sb.auth.signInWithPassword({ email: t.email, password }); if (si.error) throw si.error;
    const mine = await sb.from("leads").select("id, version").is("deleted_at", null).eq("assigned_to", t.id).limit(60);
    for (const l of mine.data ?? []) {
      const roll = rnd(); if (roll < 0.3) continue;                                         // some stay untouched
      let version = l.version as number;
      const call = async (args: Record<string, unknown>) => { const r = await sb.rpc("crm_update_lead", { p_lead_id: l.id, p_expected_version: version, ...args }); if (r.error) throw r.error; version = r.data?.version ?? version; };
      if (roll < 0.45) { await call({ p_call_outcome: "NOT_ANSWERED", p_note: "No answer — will retry." }); continue; }
      await call({ p_call_outcome: "CONNECTED", p_note: "Spoke to the student about programme options.", p_call_duration: 120 + Math.floor(rnd() * 400) });
      const depth = Math.floor(rnd() * flow.length);
      for (let k = 0; k <= depth; k++) {
        const st = flow[k]; if (st === "CONTACTED") continue;
        await call({ p_stage: st, ...(st === "COUNSELLING_SCHEDULED" ? { p_follow_up_at: new Date(Date.now() + (rnd() * 6 - 1) * 86_400_000).toISOString(), p_follow_up_type: "STUDENT_COUNSELLING" } : {}) });
      }
      if (rnd() < 0.2) await call({ p_call_outcome: "CALLBACK_REQUESTED", p_follow_up_at: new Date(Date.now() + (rnd() * 4 - 1.5) * 86_400_000).toISOString(), p_follow_up_type: "PHONE_CALL", p_note: "Asked for a callback." });
    }
  }
  console.log("Seeded 150 synthetic leads and 3 synthetic counsellors (demo.counsellor1..3@example.invalid). Do NOT run this against production.");
}
main().catch((e) => { console.error("Seed failed:", e.message ?? e); process.exit(1); });
