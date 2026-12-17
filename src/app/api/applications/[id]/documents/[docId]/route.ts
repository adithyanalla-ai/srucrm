import { NextRequest, NextResponse } from "next/server";
import { authed, handler, rpc, ApiError } from "@/lib/server/api";
import { signedUrl } from "@/lib/applications/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
/** Redirects to a 60-second signed URL — only after row-level security confirmed that this user may see this application's document. */
export const GET = handler(async (_req: NextRequest, { params }) => {
  const { id, docId } = await params; const { sb } = await authed();
  if (!/^[0-9a-f-]{36}$/i.test(docId)) throw new ApiError(404, "Document not found.", "not_found");
  const { data } = await sb.from("application_documents").select("storage_path, file_name, application_id").eq("id", docId).eq("application_id", id).maybeSingle();
  if (!data) throw new ApiError(404, "Document not found.", "not_found");
  const url = await signedUrl(data.storage_path, data.file_name);
  await rpc(sb, "crm_application_note_event", { p_app: id, p_event: "DOCUMENT_DOWNLOADED" }).catch(() => undefined);
  return NextResponse.redirect(url, 302);
});
