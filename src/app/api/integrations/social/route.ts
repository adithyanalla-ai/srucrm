import { z } from "zod";
import { ApiError, authed, body, handler } from "@/lib/server/api";
import { providerFor, subscribePage, syncHistory, type SocialPlatform } from "@/lib/server/social";
import { retryFailedWebhooks } from "@/lib/server/retries";
import { supabaseAdmin } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
const schema = z.object({ action: z.enum(["subscribe", "sync_history", "retry_failed"]), platform: z.enum(["INSTAGRAM", "FACEBOOK"]).optional() });

/** Administrator-only recovery actions for Messenger / Instagram. Nothing here sends a message to a student. */
export const POST = handler(async (req) => {
  await authed("ADMIN"); const b = await body(req, schema, 2_000); const db = supabaseAdmin();
  if (b.action === "retry_failed") {
    const { error } = await db.from("webhook_events").update({ next_retry_at: new Date().toISOString() }).in("provider", ["META_INSTAGRAM", "META_FACEBOOK"]).eq("status", "FAILED");
    if (error) throw new ApiError(500, "Could not queue the failed events.");
    return { ...(await retryFailedWebhooks()) };
  }
  const platform = (b.platform ?? "FACEBOOK") as SocialPlatform;
  try {
    if (b.action === "subscribe") { await subscribePage(); return { ok: true, message: "The Page is subscribed to Messenger events. Instagram events are subscribed in the Meta app dashboard (Instagram → Webhooks)." }; }
    return { ok: true, ...(await syncHistory(platform)) };
  } catch (e) {
    await db.from("integration_settings").update({ last_error: (e as Error).message.slice(0, 300), last_error_at: new Date().toISOString() }).eq("provider", providerFor(platform));
    throw new ApiError(502, (e as Error).message.slice(0, 250), "meta_error");
  }
});
