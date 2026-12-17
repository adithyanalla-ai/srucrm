/** Pure helpers for the lead-deletion dialog (kept free of React so they can be unit-tested). */
export const DELETE_CHUNK = 500;
export const BULK_PHRASE = "DELETE LEADS";

export type DeletePreview = {
  selected: number; found: number; not_found: number; eligible: number; eligible_ids: string[]; protected: number; out_of_scope: number;
  protected_leads: { lead_code: string; full_name: string; reasons: string[] }[];
  activity_leads: number; requires_activity_confirmation: boolean; activity_summary: { lead_code: string; full_name: string; has: string[] }[];
  test_leads: number; counsellors_affected: { full_name: string; leads: number }[]; unassigned: number; import_batches_affected: number;
  will_delete: Record<string, number>; scope: string;
};

export const chunk = <T,>(a: T[], n = DELETE_CHUNK): T[][] => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o; };

/** The server re-checks everything; this only decides whether the button may be enabled. */
export function canConfirmDelete(p: DeletePreview | undefined, typed: string, activityOk: boolean): boolean {
  if (!p || p.eligible < 1) return false;
  if (p.requires_activity_confirmation && !activityOk) return false;
  return p.selected === 1 ? true : typed.trim() === BULK_PHRASE;   // a single lead needs the explicit confirm click; bulk needs the typed phrase
}
