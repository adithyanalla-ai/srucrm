import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const gte = (v: string, min: string) => { const a = v.split(".").map(Number), b = min.split(".").map(Number); for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] > b[i]; } return true; };

describe("deployment configuration", () => {
  it("uses a patched Next.js / React and the lockfile resolves the same", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(gte(pkg.dependencies.next, "15.5.29")).toBe(true);
    expect(gte(pkg.dependencies.react, "19.2.9")).toBe(true);
    const lock = JSON.parse(read("package-lock.json"));
    expect(gte(lock.packages["node_modules/next"].version, "15.5.29")).toBe(true);
    expect(gte(lock.packages["node_modules/react"].version, "19.2.9")).toBe(true);
    expect(gte(lock.packages["node_modules/react-dom"].version, "19.2.9")).toBe(true);
  });
  it("vercel.json has no cron schedules (recurring jobs live in Supabase Cron)", () => {
    expect(JSON.parse(read("vercel.json")).crons).toBeUndefined();
  });
  it("migration 0007 schedules exactly the three intended jobs", () => {
    const sql = read("supabase/migrations/0007_supabase_cron.sql");
    const jobs = [...sql.matchAll(/cron\.schedule\('([^']+)',\s*'([^']+)'/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(jobs).toEqual(["sru-crm-upcoming-reminders */5 * * * *", "sru-crm-overdue-followups */15 * * * *", "sru-crm-webhook-retries */5 * * * *"]);
  });
  it(".env.example documents CRON_SECRET and keeps secrets blank", () => {
    const env = read(".env.example");
    expect(env).toMatch(/^CRON_SECRET=$/m);
    expect(env).toMatch(/^SUPABASE_SERVICE_ROLE_KEY=$/m);
  });
});
