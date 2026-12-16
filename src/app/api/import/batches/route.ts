import { NextRequest } from "next/server";
import { ApiError, authed, handler, rateLimit, rpc } from "@/lib/server/api";
import { ImportError, LIMITS } from "@/lib/import/xlsx";
import { parseUpload } from "@/lib/import/parse";
import { FIELDS, detectMapping } from "@/lib/import/schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Upload + stage. The file is parsed on the server (never executed), validated for type/size/rows/decompressed size, then its raw cells are staged in a private admin-only table. */
export const POST = handler(async (req: NextRequest) => {
  const { sb, profile } = await authed("ADMIN");
  if (!rateLimit(`import-upload:${profile.id}`, 30, 10 * 60_000)) throw new ApiError(429, "Too many uploads. Please wait a few minutes.");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > LIMITS.maxFileBytes + 64 * 1024) throw new ApiError(413, `The file is larger than ${LIMITS.maxFileBytes / 1048576} MB. Split it and import it in parts.`);
  let form: FormData;
  try { form = await req.formData(); } catch { throw new ApiError(400, "Upload the file as a form upload."); }
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(422, "Choose a file to upload.");
  if (file.size > LIMITS.maxFileBytes) throw new ApiError(413, `The file is larger than ${LIMITS.maxFileBytes / 1048576} MB. Split it and import it in parts.`);
  const sheet = typeof form.get("sheet") === "string" ? (form.get("sheet") as string) : null;
  const bytes = new Uint8Array(await file.arrayBuffer());

  let result;
  try { result = parseUpload(file.name, bytes, sheet); }
  catch (e) { if (e instanceof ImportError) throw new ApiError(e.status, e.message, "import_file"); throw e; }
  if (result.needsSheet) return { needs_sheet: true, sheets: result.sheets };

  const { parsed, kind, sheetName } = result;
  if (!parsed.rows.length) throw new ApiError(422, "The file only has a header row and no students.");
  const batchId = await rpc<string>(sb, "crm_import_create_batch", { p: { file_name: file.name.replace(/[\u0000-\u001f]/g, "").slice(0, 200), file_type: kind, file_size: file.size, sheet_name: sheetName, headers: parsed.headers } });
  for (let i = 0; i < parsed.rows.length; i += 1000) {
    const chunk = parsed.rows.slice(i, i + 1000).map((r) => ({ row_no: r.n, raw: r.cells }));
    await rpc(sb, "crm_import_stage_raw", { p_batch: batchId, p_rows: chunk });
  }
  return {
    batch_id: batchId, file_name: file.name, file_type: kind, sheet_name: sheetName, headers: parsed.headers, total_rows: parsed.rows.length,
    sample: parsed.rows.slice(0, 20).map((r) => ({ n: r.n, cells: r.cells })), mapping: detectMapping(parsed.headers), warnings: parsed.warnings,
    fields: FIELDS.map((f) => ({ key: f.key, label: f.label, required: !!f.required })),
  };
});
