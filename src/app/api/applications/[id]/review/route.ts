import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
const vs = z.enum(["NOT_STARTED", "PENDING", "VERIFIED", "REJECTED"]);
/** Administrator-only review: verify documents/eligibility/fee, mark under review, approve or reject. Withdrawal is the cancellation workflow (/removal). Approval never confirms an admission. */
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ action: z.enum(["UPDATE", "UNDER_REVIEW", "DOCUMENTS_PENDING", "APPROVE", "REJECT"]),
    fields: z.object({ eligibility_status: vs.optional(), fee_status: vs.optional(), document_status: vs.optional(), payment_reference: z.string().trim().max(80).optional(), remarks: z.string().trim().max(300).optional() }).default({}) }), 5_000);
  return rpc(sb, "crm_application_review", { p_app: id, p_action: b.action, p_fields: b.fields });
});
