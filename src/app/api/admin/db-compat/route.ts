import { authed, handler } from "@/lib/server/api";

export const dynamic = "force-dynamic";
const REQUIRED = "0013_fix_scoped_dashboard_functions.sql";
/**
 * Administrator-only database compatibility report. Names of missing objects only: no keys, no student data.
 * If the report function itself is missing, the database has not received migration 0013 and we say exactly that.
 */
export const GET = handler(async () => {
  const { sb } = await authed("ADMIN");
  const { data, error } = await sb.rpc("crm_schema_compat");
  if (error) {
    const missing = error.code === "PGRST202" || /Could not find the function|schema cache/i.test(error.message);
    if (missing) return { ok: false, required_migration: REQUIRED, missing: [{ kind: "function", name: "crm_schema_compat", problem: "missing: migration not applied" }] };
    throw new Error("The compatibility check could not run.");
  }
  return data;
});
