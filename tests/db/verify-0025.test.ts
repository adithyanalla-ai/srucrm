import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startDb, type TestDb } from "./harness";
let db: TestDb;
beforeAll(async () => { db = await startDb(); }, 180_000);
afterAll(async () => { await db?.stop(); });
it("verify_0025.sql returns one result table, every check ok, and contains no write statement", async () => {
  const sql = readFileSync("docs/sql/verify_0025.sql", "utf8");
  const code = sql.replace(/--.*$/gm, "").replace(/'[^']*'/g, "''");                                  // keywords inside comments / labels are not statements
  expect(code).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|create)\b\s/i);
  const rows = (await db.admin.query(sql)).rows as { n: number; check: string; ok: boolean }[];
  expect(rows).toHaveLength(15); expect(rows.filter((r) => r.ok !== true).map((r) => r.check)).toEqual([]);
});
it("the earlier consolidated script still passes after 0025", async () => {
  const rows = (await db.admin.query(readFileSync("docs/sql/verify_0023_0024.sql", "utf8"))).rows as { check: string; ok: boolean }[];
  expect(rows.filter((r) => r.ok !== true).map((r) => r.check)).toEqual([]);
});
