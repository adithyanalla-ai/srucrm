import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startDb, type TestDb } from "./harness";
let db: TestDb;
beforeAll(async () => { db = await startDb(); }, 180_000);
afterAll(async () => { await db?.stop(); });
it("verify_0027.sql returns one result table, every check ok, and contains no write statement", async () => {
  const sql = readFileSync("docs/sql/verify_0027.sql", "utf8");
  const code = sql.replace(/--.*$/gm, "").replace(/'[^']*'/g, "''");
  expect(code).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|create)\b\s/i);
  const rows = (await db.admin.query(sql)).rows as { n: number; check: string; ok: boolean }[];
  expect(rows).toHaveLength(20); expect(rows.filter((r) => r.ok !== true).map((r) => r.check)).toEqual([]);
});
it("the earlier consolidated scripts still pass after 0027", async () => {
  for (const f of ["verify_0023_0024.sql", "verify_0025.sql", "verify_0026.sql"]) {
    const rows = (await db.admin.query(readFileSync(`docs/sql/${f}`, "utf8"))).rows as { check: string; ok: boolean }[];
    expect(rows.filter((r) => r.ok !== true).map((r) => r.check), f).toEqual([]);
  }
});
