import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startDb, type TestDb } from "./harness";
let db: TestDb;
beforeAll(async () => { db = await startDb(); }, 180_000);
afterAll(async () => { await db?.stop(); });
it("verify_0023_0024.sql returns one result table, every check ok, and changes nothing", async () => {
  const sql = readFileSync("docs/sql/verify_0023_0024.sql", "utf8");
  expect(sql).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|create)\b\s/i);
  const rows = (await db.admin.query(sql)).rows as { n: number; check: string; ok: boolean }[];
  expect(rows.length).toBe(21);
  expect(rows.filter((r) => r.ok !== true).map((r) => r.check)).toEqual([]);
  expect(rows.filter((r) => r.check.startsWith("retired:"))).toHaveLength(3);
});
