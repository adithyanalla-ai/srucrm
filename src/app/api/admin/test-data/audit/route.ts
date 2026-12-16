import { authed, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Assignment / capacity audit for administrators. */
export const GET = handler(async () => { const { sb } = await authed("ADMIN"); return rpc(sb, "crm_assignment_audit", {}); });
