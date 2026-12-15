import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";
import { normaliseIndianMobile } from "@/lib/phone";

export const dynamic = "force-dynamic";
const row = z.object({
  full_name: z.string().trim().max(160).optional().default(""), mobile: z.string().trim().max(40).optional().default(""), alternate_mobile: z.string().trim().max(40).optional(),
  email: z.string().trim().max(200).optional(), state: z.string().trim().max(80).optional(), district: z.string().trim().max(120).optional(),
  qualification: z.string().trim().max(160).optional(), stream: z.string().trim().max(80).optional(), programme: z.string().trim().max(120).optional(),
  preferred_language: z.string().trim().max(40).optional(), campaign_name: z.string().trim().max(160).optional(), admission_year: z.union([z.string(), z.number()]).optional(),
}).passthrough();

export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({
    rows: z.array(row).min(1).max(5000), file_name: z.string().max(200), source_label: z.string().max(120).optional(), campaign_name: z.string().max(120).optional(),
    assign_to: z.string().uuid().optional(), consent_confirmed: z.literal(true, { errorMap: () => ({ message: "Confirm that these students may be contacted" }) }),
  }), 4_000_000);
  // Normalise phones up-front so invalid rows are reported with a clear message instead of failing inside SQL.
  const rows = b.rows.map((r) => {
    const mobile = normaliseIndianMobile(r.mobile) ?? "";
    const email = r.email && /^\S+@\S+\.\S+$/.test(r.email) ? r.email : "";
    if (!mobile && !email) return { ...r, mobile: "", email: "", full_name: "" };       // → rejected inside SQL (needs a contact) and reported in failed rows
    return { ...r, mobile, email, alternate_mobile: normaliseIndianMobile(r.alternate_mobile) ?? "", admission_year: Number(r.admission_year) || 2027 };
  });
  return rpc(sb, "crm_import_rows", { p_rows: rows, p_meta: { file_name: b.file_name, source_label: b.source_label ?? null, campaign_name: b.campaign_name ?? null, assign_to: b.assign_to ?? null, consent_confirmed: true } });
});
