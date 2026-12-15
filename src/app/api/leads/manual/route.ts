import { ApiError, authed, body, handler, rpc } from "@/lib/server/api";
import { manualLeadSchema } from "@/lib/schemas";
import { normaliseIndianMobile } from "@/lib/phone";

export const dynamic = "force-dynamic";
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN"); const b = await body(req, manualLeadSchema);
  const mobile = normaliseIndianMobile(b.mobile);
  if (!mobile) throw new ApiError(422, "Enter a valid 10-digit Indian mobile number");
  const { assign_to, source_note, ...rest } = b;
  const r = await rpc<any>(sb, "crm_create_manual_lead", { p: { ...rest, mobile, alternate_mobile: normaliseIndianMobile(b.alternate_mobile) ?? "", campaign_name: b.campaign_name || source_note || "", enquiry_type: "manual_entry" }, p_assign_to: assign_to ?? null });
  return r;
});
