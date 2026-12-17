import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
import { ALLOWED_KEYS, completionPercent, type AppData } from "@/lib/applications/template";
import { loadApp } from "@/lib/applications/server";

export const dynamic = "force-dynamic";
const value = z.union([z.string().max(300), z.boolean(), z.array(z.string().max(40)).max(20)]);
/** Saves a draft. Unknown keys are dropped (never stored), values are length-limited, and only the owner/administrator of an editable draft is accepted (the database re-checks). */
export const POST = handler(async (req, { params }) => {
  const { id } = await params; const { sb } = await authed();
  const b = await body(req, z.object({ data: z.record(value), expected_version: z.number().int().positive().optional() }), 60_000);
  const clean: AppData = {}; for (const [k, v] of Object.entries(b.data)) if (ALLOWED_KEYS.has(k)) clean[k] = v;
  const a = await loadApp(sb, id);
  const merged = { ...(a.form_data ?? {}), ...clean };
  return rpc(sb, "crm_application_save", { p_app: id, p_data: clean, p_completion: completionPercent(merged), p_expected_version: b.expected_version ?? null });
});
