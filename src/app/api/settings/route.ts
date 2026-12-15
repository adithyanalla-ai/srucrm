import { z } from "zod";
import { authed, body, handler, rpc } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const POST = handler(async (req) => {
  const { sb } = await authed("ADMIN");
  const b = await body(req, z.discriminatedUnion("key", [
    z.object({ key: z.literal("auto_assignment"), value: z.object({ enabled: z.boolean() }) }),
    z.object({ key: z.literal("retention"), value: z.object({ months: z.number().int().min(6).max(120) }) }),
  ]));
  await rpc(sb, "crm_set_setting", { p_key: b.key, p_value: b.value });
  return { saved: true };
});
