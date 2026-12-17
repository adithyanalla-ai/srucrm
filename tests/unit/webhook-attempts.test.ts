import { describe, expect, it, vi } from "vitest";

const updates: Record<string, unknown>[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => {
  const chain: any = { update: (v: Record<string, unknown>) => { updates.push(v); return chain; }, eq: () => chain, neq: () => chain, in: () => chain, then: (r: (x: unknown) => void) => r({ error: null }) };
  return { supabaseAdmin: () => ({ from: () => chain }), hasServiceRole: () => true };
});

describe("retry cap: website enquiries are not abandoned after a few hours", () => {
  it("WEBSITE keeps retrying well past 8 attempts; other providers still stop at 8", async () => {
    const { finishEvent } = await import("@/lib/server/webhooks");
    const retryAt = async (provider: "WEBSITE" | "META_LEADS" | "FORMSPREE", attempts: number) => { updates.length = 0; await finishEvent("id", provider, { ok: false, error: "down", attempts }); return (updates.find((u) => u.status === "FAILED") as any).next_retry_at as string | null; };
    expect(await retryAt("WEBSITE", 8)).not.toBeNull(); expect(await retryAt("WEBSITE", 46)).not.toBeNull(); expect(await retryAt("WEBSITE", 47)).toBeNull();
    expect(await retryAt("FORMSPREE", 20)).not.toBeNull();
    expect(await retryAt("META_LEADS", 7)).toBeNull();
    const next = new Date(await retryAt("WEBSITE", 30) as string).getTime() - Date.now(); expect(next).toBeLessThanOrEqual(6 * 3_600_000 + 1000);   // back-off stays capped at 6 h
  });
});
