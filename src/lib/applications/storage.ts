import "server-only";
import { randomUUID } from "node:crypto";
import { supabaseAdmin, hasServiceRole } from "@/lib/supabase/admin";
import { ApiError } from "@/lib/server/api";
import { ALLOWED_MIME, MAX_UPLOAD_BYTES } from "./template";

export const BUCKET = "application-documents";
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

/** File signature check: the declared type must match the real content (a renamed .exe is refused). */
export function sniffMime(b: Uint8Array): string | null {
  if (b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}
export function validateUpload(bytes: Uint8Array, declared: string): string {
  if (bytes.byteLength < 1) throw new ApiError(422, "The file is empty.", "validation");
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new ApiError(413, "Files must be 4 MB or smaller.", "too_large");
  const real = sniffMime(bytes);
  if (!real || !(ALLOWED_MIME as readonly string[]).includes(real)) throw new ApiError(422, "Only PDF, JPG and PNG files are accepted.", "validation");
  if (declared && declared !== real && !(declared === "image/jpg" && real === "image/jpeg")) throw new ApiError(422, "The file content does not match its type.", "validation");
  return real;
}
/** Server-generated, unguessable path: `<application id>/<kind>/<random>.<ext>` — the user's file name never becomes part of the path. */
export const newPath = (appId: string, kind: string, mime: string) => `${appId}/${kind.toLowerCase()}/${randomUUID()}.${EXT[mime]}`;

export function storage() {
  if (!hasServiceRole()) throw new ApiError(503, "Document storage is not configured: the server needs the Supabase service-role key.", "storage_not_configured");
  return supabaseAdmin().storage;
}
let ensured = false;
export async function ensureBucket() {
  if (ensured) return; const s = storage();
  const { data } = await s.getBucket(BUCKET);
  if (!data) { const { error } = await s.createBucket(BUCKET, { public: false, fileSizeLimit: MAX_UPLOAD_BYTES, allowedMimeTypes: [...ALLOWED_MIME] }); if (error && !/already exists/i.test(error.message)) throw new ApiError(503, "Document storage is unavailable.", "storage"); }
  else if (data.public) throw new ApiError(503, "Document storage is misconfigured: the bucket must be private.", "storage_public");
  ensured = true;
}
export async function putObject(path: string, bytes: Uint8Array, contentType: string) {
  await ensureBucket(); const { error } = await storage().from(BUCKET).upload(path, bytes, { contentType, upsert: false });
  if (error) throw new ApiError(502, "The file could not be stored. Nothing was saved.", "storage");
}
export async function getObject(path: string): Promise<Uint8Array> {
  const { data, error } = await storage().from(BUCKET).download(path);
  if (error || !data) throw new ApiError(404, "The file could not be found.", "not_found");
  return new Uint8Array(await data.arrayBuffer());
}
export async function removeObjects(paths: string[]) { if (paths.length && hasServiceRole()) await storage().from(BUCKET).remove(paths).catch(() => undefined); }
/** Short-lived (60 s) signed URL — only ever issued after the caller passed the database authorisation check. */
export async function signedUrl(path: string, filename: string): Promise<string> {
  const { data, error } = await storage().from(BUCKET).createSignedUrl(path, 60, { download: filename });
  if (error || !data) throw new ApiError(404, "The file could not be found.", "not_found");
  return data.signedUrl;
}

// hasServiceRole is re-exported for callers that must degrade gracefully when storage is not configured.
export const storageConfigured = () => hasServiceRole();
