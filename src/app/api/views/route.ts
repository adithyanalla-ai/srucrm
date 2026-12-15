import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.discriminatedUnion("action", [
    z.object({ action: z.literal("save"), name: z.string().trim().min(2).max(60), filters: z.record(z.string(), z.unknown()) }),
    z.object({ action: z.literal("delete"), id: z.string().uuid() }),
  ]));
  if (b.action === "save") return { id: await rpc<string>(sb, "crm_save_view", { p_name: b.name, p_filters: b.filters, p_shared: true }) };
  await rpc(sb, "crm_delete_view", { p_id: b.id }); return { deleted: true };
});
