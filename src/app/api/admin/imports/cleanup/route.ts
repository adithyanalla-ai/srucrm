import { NextRequest } from "next/server";
import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
/**
 * Deletes the eligible imported leads of the selected batches in ONE transaction. The database re-checks the administrator role, the exact
 * phrase and that the previewed counts still hold; nothing is deleted if anything changed since the preview.
 */
export const POST = handler(async (req: NextRequest) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.object({ batch_ids: z.array(z.string().uuid()).min(1).max(50), phrase: z.string().max(40), expected_leads: z.number().int().min(0).max(1_000_000), expected_repeats: z.number().int().min(0).max(1_000_000) }), 5_000);
  return rpc(sb, "crm_import_cleanup_execute", { p_batches: b.batch_ids, p_phrase: b.phrase, p_expected_leads: b.expected_leads, p_expected_repeats: b.expected_repeats });
});
