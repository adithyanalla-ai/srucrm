import { NextRequest } from "next/server";
import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** Read-only preview of "distribute all unassigned leads evenly": eligible leads, receiving counsellors, expected counts, exclusions. Assigns nothing. */
export const POST = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ scope: z.enum(["PRODUCTION", "TEST", "ALL"]).default("PRODUCTION") }), 2_000);
  return rpc(sb, "crm_distribute_unassigned_preview", { p_scope: b.scope });
});
