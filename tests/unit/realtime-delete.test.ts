import { describe, expect, it, vi } from "vitest";
import { LEAD_KEYS, bindCrmListeners } from "../../src/hooks/useRealtime";

/** A deleted import must disappear from every open screen without a manual refresh: DELETE events invalidate every lead-dependent query. */
function fakeChannel() {
  const handlers: { table: string; event: string; cb: () => void }[] = [];
  const ch = { on: (_t: string, f: { table: string; event: string }, cb: () => void) => { handlers.push({ table: f.table, event: f.event, cb }); return ch; } };
  return { ch, handlers };
}
describe("realtime delete synchronisation", () => {
  it("listens to every event type (including DELETE) on all lead-dependent tables", () => {
    const { ch, handlers } = fakeChannel(); bindCrmListeners(ch, () => undefined);
    for (const table of ["leads", "follow_ups", "call_logs", "notifications", "whatsapp_conversations", "whatsapp_messages", "applications", "admissions", "lead_status_history", "import_batches"])
      expect(handlers.find((h) => h.table === table)?.event, table).toBe("*");
  });
  it("a leads DELETE refreshes dashboards, lists, pipeline, assignment/capacity, follow-ups, calls, sidebar badges, reports, search and team performance", () => {
    const { ch, handlers } = fakeChannel(); const bump = vi.fn(); bindCrmListeners(ch, bump);
    handlers.find((h) => h.table === "leads")!.cb();
    const keys: string[] = bump.mock.calls[0][1];
    for (const k of ["stats", "charts", "leads", "pipeline", "team", "follow-ups", "calls", "calendar", "nav-counts", "performance", "sources", "campaigns", "global-search", "wa", "notifications", "applications", "import-overview", "assignment-audit"])
      expect(keys, k).toContain(k);
    expect(keys).toEqual(LEAD_KEYS);
  });
  it("cascaded deletes of follow-ups and call logs also refresh their screens", () => {
    const { ch, handlers } = fakeChannel(); const bump = vi.fn(); bindCrmListeners(ch, bump);
    handlers.find((h) => h.table === "follow_ups")!.cb(); handlers.find((h) => h.table === "call_logs")!.cb();
    expect(bump.mock.calls[0][1]).toEqual(expect.arrayContaining(["follow-ups", "calendar", "nav-counts"]));
    expect(bump.mock.calls[1][1]).toEqual(expect.arrayContaining(["calls", "team"]));
  });
  it("an assignment change (leads UPDATE) reconciles dashboards, lists, counsellor management, team performance, sidebar counts and import history", () => {
    const { ch, handlers } = fakeChannel(); const bump = vi.fn(); bindCrmListeners(ch, bump);
    handlers.find((h) => h.table === "leads")!.cb(); handlers.find((h) => h.table === "import_batches")!.cb();
    expect(bump.mock.calls[0][1]).toEqual(expect.arrayContaining(["stats", "leads", "team", "nav-counts", "performance", "queue", "pipeline", "assignment-audit"]));
    expect(bump.mock.calls[1][1]).toEqual(expect.arrayContaining(["import-overview", "import-batches"]));
  });
});
