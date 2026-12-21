import { NextRequest, NextResponse } from "next/server";
import { ApiError, authed, handler } from "@/lib/server/api";
import { attachmentHostOk, socialEnv } from "@/lib/server/social";
import { messageVisible } from "@/lib/server/social-access";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const MAX = 15 * 1024 * 1024;
/** Streams one attachment. Access is decided by the caller's own session (row-level security on the message); the Meta file URL itself never reaches the browser. */
export const GET = handler(async (req: NextRequest) => {
  const { sb } = await authed(); const p = req.nextUrl.searchParams; const m = p.get("m") ?? ""; const i = Number(p.get("i") ?? 0);
  if (!/^[0-9a-f-]{36}$/i.test(m) || !Number.isInteger(i) || i < 0 || i > 20) throw new ApiError(400, "Invalid request.");
  if (!(await messageVisible(sb, m))) throw new ApiError(404, "Attachment not found.");
  const r = await supabaseAdmin().rpc("crm_social_attachment_get", { p_message: m, p_idx: i });
  const a = r.data as { url?: string; mime?: string; kind?: string; name?: string } | null;
  if (!a?.url) throw new ApiError(404, "Attachment not found.");
  if (!attachmentHostOk(a.url)) throw new ApiError(422, "This attachment cannot be shown.");
  const up = await fetch(a.url, { headers: socialEnv().token && /fbsbx\.com$/i.test(new URL(a.url).hostname) ? { Authorization: `Bearer ${socialEnv().token}` } : {}, cache: "no-store", redirect: "error" }).catch(() => null);
  if (!up || !up.ok) throw new ApiError(410, "Meta no longer serves this file (links expire).");
  const len = Number(up.headers.get("content-length") ?? 0); if (len > MAX) throw new ApiError(413, "File too large to preview.");
  const type = up.headers.get("content-type") ?? a.mime ?? "application/octet-stream";
  const safe = /^(image\/(jpeg|png|gif|webp)|video\/mp4|audio\/(mpeg|mp4|aac|ogg|wav))/i.test(type);
  return new NextResponse(up.body, { headers: { "Content-Type": safe ? type : "application/octet-stream", "Content-Disposition": safe ? "inline" : `attachment; filename="${(a.name ?? "file").replace(/[^\w.\- ]/g, "_").slice(0, 80)}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
});
