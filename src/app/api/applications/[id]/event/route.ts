import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/** History-only note (e.g. "pre-filled form downloaded"). Never creates, submits or counts an application. */
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed();
  const b = await body(req, z.object({ event: z.enum(["BLANK_DOWNLOADED", "PREFILLED_DOWNLOADED", "PDF_DOWNLOADED", "DOCUMENT_DOWNLOADED"]) }), 500);
  await rpc(sb, "crm_application_note_event", { p_app: id, p_event: b.event }); return { ok: true };
});
