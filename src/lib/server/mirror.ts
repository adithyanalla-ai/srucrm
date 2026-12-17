import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";

/**
 * Formspree is the independent secondary copy of every website enquiry. The CRM remains the primary store.
 * This module is only used to RE-SEND a copy that the website reported as definitely not delivered (status FAILED).
 * A timeout / unparseable answer is AMBIGUOUS: Formspree may already hold the submission, so it is never re-sent automatically
 * (an administrator can resend it deliberately after checking the Formspree inbox and spam folder).
 */
export const FORMSPREE_DEFAULT = "https://formspree.io/f/xvkrrwbe";
const origin = () => (process.env.WEBSITE_ORIGIN || "https://sruraipur.vercel.app").replace(/\/+$/, "");
export const formspreeEndpoint = () => {
  const u = (process.env.FORMSPREE_ENDPOINT || FORMSPREE_DEFAULT).trim();
  return /^https:\/\/formspree\.io\/f\/[A-Za-z0-9]+$/.test(u) ? u : FORMSPREE_DEFAULT;
};

export type MirrorOutcome = { status: "DELIVERED" | "FAILED" | "AMBIGUOUS"; http_status?: number; error_class?: string };

/** Pure classification of a Formspree answer so it is testable: 2xx is delivered only when the body does not say otherwise. */
export function classifyFormspree(httpStatus: number, body: unknown): MirrorOutcome {
  const b = (body && typeof body === "object" ? body : {}) as { ok?: unknown; errors?: unknown; error?: unknown };
  if (httpStatus >= 200 && httpStatus < 300) {
    if (b.ok === false || (Array.isArray(b.errors) && b.errors.length) || b.error) return { status: "FAILED", http_status: httpStatus, error_class: "rejected" };
    return { status: "DELIVERED", http_status: httpStatus };
  }
  if (httpStatus === 429) return { status: "FAILED", http_status: httpStatus, error_class: "rate_limited" };
  if (httpStatus === 403) return { status: "FAILED", http_status: httpStatus, error_class: "forbidden" };
  if (httpStatus === 404) return { status: "FAILED", http_status: httpStatus, error_class: "not_found" };
  if (httpStatus >= 500) return { status: "FAILED", http_status: httpStatus, error_class: "server_error" };
  return { status: "FAILED", http_status: httpStatus, error_class: "rejected" };
}

export async function sendFormspree(payload: Record<string, unknown>, timeoutMs = 9000): Promise<MirrorOutcome> {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(formspreeEndpoint(), {
      method: "POST", signal: ctl.signal, cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json", Origin: origin(), Referer: `${origin()}/`, "User-Agent": "Mozilla/5.0 (compatible; SRU-Admissions-Mirror/1.0)" },
      body: JSON.stringify({ ...payload, _gotcha: "" }),
    });
    let json: unknown = null; try { json = await res.json(); } catch { /* non-JSON body */ }
    return classifyFormspree(res.status, json);
  } catch (e) {
    return { status: "AMBIGUOUS", error_class: (e as Error)?.name === "AbortError" ? "timeout" : "network" };      // the request may have reached Formspree
  } finally { clearTimeout(t); }
}

const subjectOf = (p: Record<string, any>) => `New ${p.enquiry_type === "scholarship_enquiry" ? "scholarship" : "admission"} enquiry — SRU`;
const formspreeBody = (raw: Record<string, any>) => { const p = (raw?.submission ?? raw) as Record<string, any>; return { _subject: subjectOf(p), ...p }; };

export async function recordMirror(submissionId: string, o: MirrorOutcome, via: "retry" | "manual") {
  await (supabaseAdmin() as any).rpc("crm_record_delivery", { p: { submission_id: submissionId, channel: "FORMSPREE", status: o.status, http_status: o.http_status ?? null, error_class: o.error_class ?? null, via } });
}

/** Cron step: re-send FAILED copies (never AMBIGUOUS) from the stored website payload — same submission id — with exponential back-off recorded in the database. */
export async function retryFormspreeMirrors() {
  const db = supabaseAdmin() as any;
  const claimed = await db.rpc("crm_claim_mirror_retries", { p_limit: 25 });
  if (claimed.error) return { mirror_retried: 0, mirror_delivered: 0, mirror_failed: 0, mirror_skipped: true as const };
  let delivered = 0, failed = 0; const rows = (claimed.data ?? []) as { submission_id: string; payload: Record<string, unknown> | null }[];
  for (const r of rows) {
    if (!r.payload) continue;
    const o = await sendFormspree(formspreeBody(r.payload as Record<string, any>));
    await recordMirror(r.submission_id, o, "retry");
    if (o.status === "DELIVERED") delivered++; else failed++;
  }
  return { mirror_retried: rows.length, mirror_delivered: delivered, mirror_failed: failed };
}

/** Administrator-initiated resend of one submission (used for AMBIGUOUS copies after checking Formspree). */
export async function resendMirror(submissionId: string): Promise<MirrorOutcome | null> {
  const db = supabaseAdmin() as any;
  const ev = await db.from("webhook_events").select("payload").eq("provider", "WEBSITE").eq("external_event_id", submissionId).maybeSingle();
  if (!ev.data?.payload) return null;
  const o = await sendFormspree(formspreeBody(ev.data.payload));
  await recordMirror(submissionId, o, "manual");
  return o;
}
