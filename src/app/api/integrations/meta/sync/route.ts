import { z } from "zod";
import { ApiError, authed, body, handler } from "@/lib/server/api";
import { GRAPH, metaCanFetch, processMetaLead, type MetaLead } from "@/lib/server/meta";
import { recordEvent, finishEvent } from "@/lib/server/webhooks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Admin-only historical import from an Instant Form via the official Graph API (`/{form_id}/leads`). Idempotent on the Meta lead id. */
export const POST = handler(async (req) => {
  await authed("ADMIN");
  if (!metaCanFetch()) throw new ApiError(503, "META_PAGE_ACCESS_TOKEN is not configured, so historical leads cannot be retrieved.", "not_configured");
  const b = await body(req, z.object({ form_id: z.string().regex(/^\d+$/, "Form IDs are numeric"), max: z.number().int().min(1).max(500).default(200) }));
  let url: string | null = `${GRAPH()}/${b.form_id}/leads?fields=id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data,platform&limit=50&access_token=${encodeURIComponent(process.env.META_PAGE_ACCESS_TOKEN!)}`;
  let seen = 0, created = 0, existing = 0, failed = 0;
  while (url && seen < b.max) {
    const r: Response = await fetch(url, { cache: "no-store" }); const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(502, `Meta Graph API: ${j?.error?.message ?? r.status}`);
    for (const l of (j.data ?? []) as MetaLead[]) {
      if (seen++ >= b.max) break;
      const ev = await recordEvent("META_LEADS", l.id, "historical_import", { leadgen_id: l.id, form_id: b.form_id }, true);
      if (ev.replay) { existing++; continue; }
      try { const out = await processMetaLead({ leadgen_id: l.id, form_id: b.form_id }); await finishEvent(ev.id, "META_LEADS", { ok: true, leadId: out.lead_id }); if (out.duplicate_event) existing++; else created++; }
      catch (e) { failed++; await finishEvent(ev.id, "META_LEADS", { ok: false, error: (e as Error).message, attempts: ev.attempts }); }
    }
    url = j.paging?.next ?? null;
  }
  return { scanned: seen, created, existing, failed };
});
