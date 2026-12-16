import { NextRequest } from "next/server";
import { z } from "zod";
import { ApiError, authed, body, handler, rpc } from "@/lib/server/api";
import { SOURCE_CATEGORIES, FIELDS } from "@/lib/import/schema";

export const dynamic = "force-dynamic";
const uuid = z.string().uuid();

export const GET = handler(async (_req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = uuid.safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  const { data, error } = await sb.from("import_batches").select("*").eq("id", id.data).maybeSingle();
  if (error || !data) throw new ApiError(404, "Import not found.");
  return { ...data, fields: FIELDS.map((f) => ({ key: f.key, label: f.label, required: !!f.required })) };
});

const keys = FIELDS.map((f) => f.key) as [string, ...string[]];
const config = z.object({
  mapping: z.record(z.string().regex(/^\d{1,2}$/), z.union([z.enum(keys), z.literal("")])),
  source_category: z.enum(SOURCE_CATEGORIES), campaign_name: z.string().trim().max(200).optional().default(""),
  admission_year: z.number().int().min(2000).max(2100).default(2027),
  duplicate_mode: z.enum(["MATCH", "SKIP"]), assignment_mode: z.enum(["NONE", "SINGLE", "AUTO", "COLUMN"]),
  assign_to: z.string().uuid().nullish(), consent_confirmed: z.boolean(),
  is_test: z.boolean().optional().default(false), override_capacity: z.boolean().optional().default(false),
}).superRefine((v, c) => {
  const vals = Object.values(v.mapping).filter(Boolean);
  if (new Set(vals).size !== vals.length) c.addIssue({ code: "custom", message: "Each CRM field can be mapped to only one column", path: ["mapping"] });
  for (const req of ["full_name", "mobile"]) if (!vals.includes(req)) c.addIssue({ code: "custom", message: `Map a column to ${FIELDS.find((f) => f.key === req)!.label}`, path: ["mapping"] });
  if (v.assignment_mode === "COLUMN" && !vals.includes("assignee")) c.addIssue({ code: "custom", message: "Map the Assigned Counsellor column to assign from the file", path: ["mapping"] });
  if (v.assignment_mode === "SINGLE" && !v.assign_to) c.addIssue({ code: "custom", message: "Choose a counsellor", path: ["assign_to"] });
});

export const PATCH = handler(async (req: NextRequest, ctx) => {
  const { sb } = await authed("ADMIN");
  const id = uuid.safeParse((await ctx.params).id); if (!id.success) throw new ApiError(404, "Import not found.");
  const b = await body(req, config, 20_000);
  return rpc(sb, "crm_import_configure", { p_batch: id.data, p: { ...b, assign_to: b.assign_to ?? null } });
});
