import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const POST = handler(async (req, { params }) => {
  const { docId } = await params; const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ status: z.enum(["PENDING", "VERIFIED", "REJECTED"]), note: z.string().trim().max(300).optional() }), 2_000);
  return rpc(sb, "crm_application_document_review", { p_doc: docId, p_status: b.status, p_note: b.note ?? null });
});
