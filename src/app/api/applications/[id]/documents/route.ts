import { NextRequest } from "next/server";
import { authed, handler, rpc, ApiError, newRef } from "@/lib/server/api";
import { ALL_DOC_KINDS } from "@/lib/applications/template";
import { loadApp, newPath, putObject, removeObjects, validateUpload } from "@/lib/applications/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;
/**
 * Multipart upload: fields `kind` and `file`. Order matters for safety: (1) row-level security proves the caller may see this application,
 * (2) the file content is sniffed and size-limited, (3) it is stored under a server-generated path in the PRIVATE bucket, (4) the database
 * function re-checks authorisation (counsellors: assigned leads only) and records the document + replacement history; if (4) fails the file is removed.
 */
export const POST = handler(async (req: NextRequest, { params }) => {
  const { id } = await params; const { sb } = await authed();
  const len = Number(req.headers.get("content-length") ?? 0); if (len > 4_400_000) throw new ApiError(413, "Files must be 4 MB or smaller.", "too_large");
  await loadApp(sb, id);
  let form: FormData; try { form = await req.formData(); } catch { throw new ApiError(400, "The upload could not be read.", "validation"); }
  const kind = String(form.get("kind") ?? "").toUpperCase(); const file = form.get("file");
  if (!ALL_DOC_KINDS.includes(kind)) throw new ApiError(422, "Choose the document type.", "validation");
  if (!(file instanceof File)) throw new ApiError(422, "Choose a file to upload.", "validation");
  const bytes = new Uint8Array(await file.arrayBuffer()); const mime = validateUpload(bytes, file.type);
  const path = newPath(id, kind, mime);
  await putObject(path, bytes, mime);
  try { return await rpc(sb, "crm_application_register_document", { p_app: id, p_kind: kind, p_path: path, p_name: file.name || "document", p_mime: mime, p_size: bytes.byteLength }); }
  catch (e) { await removeObjects([path]); if (!(e instanceof ApiError)) console.error(JSON.stringify({ evt: "upload_failed", ref: newRef(), op: "application_document", stage: "register" })); throw e; }
});
