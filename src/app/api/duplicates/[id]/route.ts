import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
const schema = z.object({
  action: z.enum(["MERGE", "KEEP_SEPARATE", "LINK_REPEAT", "REVIEW_LATER", "DISMISS"]),
  survivor: z.string().uuid().optional(), resolution: z.enum(["ARCHIVE_OTHER_APPLICATION"]).optional(),
  note: z.string().max(500).optional(), shared_guardian: z.boolean().optional(), snooze_days: z.number().int().min(1).max(60).optional(),
});
/** Administrator-only review decision. Authorisation and every protected-record rule are enforced again inside the database function. */
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN"); const { action, ...rest } = await body(req, schema);
  const p = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
  const res = await rpc(sb, "crm_duplicate_decide", { p_id: id, p_action: action === "DISMISS" ? "KEEP_SEPARATE" : action, p });
  return { resolved: action, result: res };
});
