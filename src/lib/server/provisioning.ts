import "server-only";
import crypto from "node:crypto";
import { ApiError } from "@/lib/server/api";

export type Category = "validation" | "permission" | "duplicate" | "weak_password" | "rate_limit" | "invalid_email" | "api_key" | "constraint" | "network" | "unknown";
type Errish = { code?: string | number; status?: number; name?: string; message?: string } | null | undefined;

/** Classify a Postgres / PostgREST / GoTrue error into a safe category. Looks only at codes and generic message patterns. */
export function classify(e: Errish): Category {
  if (!e) return "unknown";
  const code = String(e.code ?? ""), msg = String(e.message ?? ""), st = Number(e.status ?? 0);
  if (code === "42501" || /permission denied|row-level security/i.test(msg)) return "permission";
  if (code === "23505" || code === "email_exists" || code === "user_already_exists" || /already (been )?registered|already exists/i.test(msg)) return "duplicate";
  if (code === "weak_password" || /password (is too weak|should be)/i.test(msg)) return "weak_password";
  if (st === 429 || code === "over_email_send_rate_limit" || code === "over_request_rate_limit" || /rate limit/i.test(msg)) return "rate_limit";
  if (code === "email_address_invalid" || code === "validation_failed" && /email/i.test(msg)) return "invalid_email";
  if (code === "23503" || code === "23514" || code === "23502" || code === "22P02") return "constraint";
  if (st === 401 || st === 403 || /invalid api key|invalid jwt|not allowed|bad_jwt|no_authorization/i.test(msg) || code === "not_admin" || code === "bad_jwt") return "api_key";
  if (/fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|network/i.test(msg)) return "network";
  return "unknown";
}

/** What an administrator may be told. No identifiers, no secrets, no raw database text. */
export const SAFE_MESSAGE: Record<Category, [number, string]> = {
  validation: [422, "Please check the form and try again."],
  permission: [500, "The server's database permissions are incomplete (service role cannot write user profiles). Apply the latest database migration (0010_fix_counsellor_provisioning.sql), then try again."],
  duplicate: [409, "An account with this email already exists."],
  weak_password: [422, "That password was rejected as too weak. Use at least 10 characters with letters and numbers."],
  rate_limit: [429, "Supabase is limiting emails/requests right now. Wait a few minutes, or create the counsellor with a temporary password instead."],
  invalid_email: [422, "That email address was not accepted. Check it and try again."],
  api_key: [500, "The server could not authenticate to Supabase with its secret key. Check SUPABASE_SERVICE_ROLE_KEY in Vercel (it must be the project's secret key) and redeploy."],
  constraint: [500, "The profile did not satisfy a database rule, so nothing was created. Please report this reference to the developer."],
  network: [502, "Could not reach Supabase. Nothing was created — please try again."],
  unknown: [500, "The counsellor could not be created. Nothing was left behind — please try again, and report the reference below if it persists."],
};

export const keyKind = (k: string | undefined) => !k ? "missing" : k.startsWith("sb_secret_") ? "sb_secret" : k.startsWith("sb_publishable_") ? "publishable(WRONG)" : k.split(".").length === 3 ? "legacy_jwt" : "unrecognised";

const redact = (s: string) => s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "[id]").replace(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/g, "[jwt]").replace(/sb_(secret|publishable)_\w+/g, "[key]").slice(0, 200);

export function makeLogger(requestId: string) {
  return (stage: string, extra: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ event: "counsellor_provisioning", request_id: requestId, stage, ...extra });
    (extra.ok === false ? console.error : console.info)(line);
  };
}
export const errFields = (e: Errish) => ({ pg_or_auth_code: e?.code ?? null, http_status: e?.status ?? null, category: classify(e), detail: redact(String(e?.message ?? "")) });
export const newRequestId = () => crypto.randomBytes(4).toString("hex");

export function toApiError(e: Errish, requestId: string): ApiError {
  const cat = classify(e), [status, msg] = SAFE_MESSAGE[cat];
  return new ApiError(status, `${msg} (ref ${requestId})`, `provision_${cat}`);
}
