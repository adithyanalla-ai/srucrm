import "server-only";
import crypto from "node:crypto";
import { safeEqual } from "@/lib/server/webhooks";

/** Why a scheduled-job request was refused. Safe to return to the caller and to log: it never contains a secret or header value. */
export type CronAuthFailure = "not_configured" | "missing_header" | "malformed_header" | "secret_mismatch";
export type CronAuthResult = { ok: true } | { ok: false; status: 401 | 503; reason: CronAuthFailure };

/** Secrets pasted into dashboards often carry a trailing newline/space or wrapping quotes; neither side of the comparison should depend on that. */
export function normalizeSecret(v: string | null | undefined): string {
  let s = (v ?? "").trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) s = s.slice(1, -1).trim();
  return s;
}
/** First 8 hex chars of SHA-256: lets an operator compare the secret on both sides (Vercel log vs Supabase `crm_cron_diagnose()`) without revealing it. */
export const fingerprint = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 8);

export function checkCronAuth(authorization: string | null, envSecret: string | undefined): CronAuthResult & { diag?: Record<string, unknown> } {
  const expected = normalizeSecret(envSecret);
  if (!expected) return { ok: false, status: 503, reason: "not_configured" };
  if (!authorization) return { ok: false, status: 401, reason: "missing_header" };
  const m = authorization.trim().match(/^Bearer\s+([\s\S]+)$/i);
  if (!m) return { ok: false, status: 401, reason: "malformed_header" };
  const presented = normalizeSecret(m[1]);
  if (presented && safeEqual(presented, expected)) return { ok: true };
  return { ok: false, status: 401, reason: "secret_mismatch", diag: { length_match: presented.length === expected.length, presented_fp: fingerprint(presented), expected_fp: fingerprint(expected) } };
}

/** Logs the failure CATEGORY only (plus non-reversible fingerprints on a mismatch). Never logs the header, the secret, or request data. */
export function logCronAuthFailure(route: string, r: Extract<ReturnType<typeof checkCronAuth>, { ok: false }>) {
  console.warn(JSON.stringify({ event: "cron_auth_failed", route, reason: r.reason, status: r.status, ...(r.diag ?? {}) }));
}
