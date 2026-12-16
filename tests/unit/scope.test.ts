import { describe, expect, it } from "vitest";
import { scopeFlag, withScope } from "../../src/hooks/useScope";

describe("lead scope helpers", () => {
  it("production is the default meaning: false filter; TEST true; ALL no filter", () => {
    expect(scopeFlag("PRODUCTION")).toBe(false); expect(scopeFlag("TEST")).toBe(true); expect(scopeFlag("ALL")).toBeNull();
    expect(scopeFlag("garbage")).toBe(false);          // unknown values can never widen the view to test data
  });
  it("withScope adds the eq filter on the right column, or nothing for ALL", () => {
    const calls: [string, boolean][] = []; const q = { eq(c: string, v: boolean) { calls.push([c, v]); return q; } };
    withScope(q, "PRODUCTION"); withScope(q, "TEST", "leads.is_synthetic"); withScope(q, "ALL");
    expect(calls).toEqual([["is_synthetic", false], ["leads.is_synthetic", true]]);
  });
});
