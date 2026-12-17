import { describe, expect, it } from "vitest";
import { BULK_PHRASE, DELETE_CHUNK, canConfirmDelete, chunk, type DeletePreview } from "../../src/lib/leadDelete";
import { describeDbError } from "../../src/hooks/useData";

const P = (o: Partial<DeletePreview> = {}): DeletePreview => ({ selected: 3, found: 3, not_found: 0, eligible: 3, eligible_ids: ["a", "b", "c"], protected: 0, out_of_scope: 0, protected_leads: [], activity_leads: 0, requires_activity_confirmation: false, activity_summary: [], test_leads: 0, counsellors_affected: [], unassigned: 3, import_batches_affected: 0, will_delete: {}, scope: "PRODUCTION", ...o });

describe("lead deletion confirmation gating", () => {
  it("bulk needs the exact phrase", () => {
    expect(canConfirmDelete(P(), "", false)).toBe(false);
    expect(canConfirmDelete(P(), "delete leads", false)).toBe(false);
    expect(canConfirmDelete(P(), BULK_PHRASE, false)).toBe(true);
  });
  it("a single lead needs only the explicit confirm click", () => expect(canConfirmDelete(P({ selected: 1, eligible: 1 }), "", false)).toBe(true));
  it("nothing eligible can never be confirmed", () => expect(canConfirmDelete(P({ eligible: 0 }), BULK_PHRASE, true)).toBe(false));
  it("genuine activity needs the extra confirmation", () => {
    const p = P({ requires_activity_confirmation: true, activity_leads: 1 });
    expect(canConfirmDelete(p, BULK_PHRASE, false)).toBe(false);
    expect(canConfirmDelete(p, BULK_PHRASE, true)).toBe(true);
  });
  it("no preview, no delete", () => expect(canConfirmDelete(undefined, BULK_PHRASE, true)).toBe(false));
});
describe("chunking", () => {
  it("splits into server-sized batches without losing or duplicating ids", () => {
    const ids = Array.from({ length: 1234 }, (_, i) => String(i)); const c = chunk(ids);
    expect(c.map((x) => x.length)).toEqual([DELETE_CHUNK, DELETE_CHUNK, 234]); expect(c.flat()).toEqual(ids);
  });
  it("empty input gives no requests", () => expect(chunk([])).toEqual([]));
});
describe("missing-function hint", () => {
  it("points at migration 0017 for the deletion functions", () => expect(describeDbError({ message: "Could not find the function public.crm_lead_delete_preview(p_lead_ids) in the schema cache", code: "PGRST202" })).toContain("0017_manual_and_bulk_lead_deletion.sql"));
});
