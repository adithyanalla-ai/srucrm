import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import type { ZodType, ZodTypeDef } from "zod";
import { supabaseServer } from "@/lib/supabase/server";
import type { Profile } from "@/lib/types";
import type { Role } from "@/lib/constants";

export class ApiError extends Error { constructor(public status: number, message: string, public code?: string) { super(message); } }
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Authenticate the caller from the session cookie and (optionally) require a role. Authorisation is ALWAYS re-checked in SQL too. */
export async function authed(role?: Role) {
  const sb = await supabaseServer();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) throw new ApiError(401, "Please sign in again.");
  const { data: profile } = await sb.from("user_profiles").select("id, full_name, email, phone, role, is_active, is_available, daily_capacity").eq("id", user.id).maybeSingle();
  if (!profile?.is_active) throw new ApiError(403, "Your account is inactive.");
  if (role && profile.role !== role) throw new ApiError(403, "You do not have permission to do this.");
  return { sb, profile: profile as Profile };
}

export async function body<T>(req: NextRequest, schema: ZodType<T, ZodTypeDef, any>, maxBytes = 200_000): Promise<T> {
  const text = await req.text();
  if (text.length > maxBytes) throw new ApiError(413, "Request too large.");
  let raw: unknown;
  try { raw = JSON.parse(text || "{}"); } catch { throw new ApiError(400, "Invalid JSON."); }
  const r = schema.safeParse(raw);
  if (!r.success) throw new ApiError(422, r.error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "), "validation");
  return r.data;
}

/** Translate Postgres errors raised by our RPCs into honest HTTP responses. Nothing is ever reported as saved unless the transaction committed. */
export function pgToApi(e: { message: string; code?: string } | null): ApiError | null {
  if (!e) return null;
  const m = e.message || "Request failed";
  if (e.code === "40001" || /version_conflict/.test(m)) return new ApiError(409, "This lead was just updated by someone else. Refresh to see the latest version before saving again.", "version_conflict");
  if (e.code === "42501" || /permission denied|access denied|Administrator permission/i.test(m)) return new ApiError(403, "You do not have permission to do this.", "forbidden");
  if (e.code === "P0001") return new ApiError(422, m.replace(/^error:\s*/i, ""), "rule");
  if (e.code === "23505") return new ApiError(409, "This record already exists.", "duplicate");
  console.error("[api] database error", e.code, m);
  return new ApiError(500, "The change could not be saved. Nothing was changed — please try again.", "db");
}

export function handler(fn: (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<NextResponse | unknown>) {
  return async (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => {
    try {
      const out = await fn(req, ctx);
      return out instanceof NextResponse ? out : json({ ok: true, data: out ?? null });
    } catch (e) {
      if (e instanceof ApiError) return json({ ok: false, code: e.code ?? "error", message: e.message }, e.status);
      console.error("[api] unexpected", e);
      return json({ ok: false, code: "server", message: "Unexpected server error. Nothing was changed." }, 500);
    }
  };
}

/** Run an RPC as the signed-in user; throw an ApiError on any failure. */
export async function rpc<T>(sb: Awaited<ReturnType<typeof supabaseServer>>, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(fn, args);
  const err = pgToApi(error);
  if (err) throw err;
  return data as T;
}

// Small in-memory limiter (per server instance). Add an edge limiter (Vercel WAF / Upstash) for hard guarantees across instances.
const buckets = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now(); const b = buckets.get(key);
  if (!b || b.reset < now) { buckets.set(key, { n: 1, reset: now + windowMs }); if (buckets.size > 5000) for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k); return true; }
  b.n++; return b.n <= limit;
}
export const clientIp = (req: NextRequest) => (req.headers.get("x-forwarded-for")?.split(",")[0] || req.headers.get("x-real-ip") || "0.0.0.0").trim();
