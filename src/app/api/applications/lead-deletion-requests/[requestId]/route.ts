import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
import { purgeStorageQueue } from "@/lib/server/storage-cleanup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** Administrator: APPROVE (runs the atomic delete, re-checking every rule) or REJECT. Requester: WITHDRAW. The database enforces who may do what. */
export const POST = handler(async (req, { params }) => {
  const { requestId } = await params; const { sb } = await authed();
  const b = await body(req, z.object({ decision: z.enum(["APPROVE", "REJECT", "WITHDRAW"]), note: z.string().trim().max(300).optional() }), 2_000);
  if (b.decision === "WITHDRAW") return rpc(sb, "crm_application_lead_request_withdraw", { p_request: requestId });
  const out = await rpc<Record<string, unknown>>(sb, "crm_application_lead_request_decide", { p_request: requestId, p_approve: b.decision === "APPROVE", p_note: b.note ?? null });
  if (b.decision === "APPROVE") await purgeStorageQueue(25).catch(() => undefined);
  return out;
});
