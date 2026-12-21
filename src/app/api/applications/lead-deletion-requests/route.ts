import { authed, handler } from "@/lib/server/api";
import { ApiError } from "@/lib/server/api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Pending (and the most recent decided) requests to delete a student with its draft application. RLS: administrators see all, a counsellor only their own. */
export const GET = handler(async () => {
  const { sb } = await authed();
  const { data, error } = await sb.from("lead_deletion_requests")
    .select("id, application_id, reference_number, lead_code, student_name, requested_by_name, reason, status, decided_by_name, decided_at, decision_note, created_at, is_test")
    .order("created_at", { ascending: false }).limit(40);
  if (error) throw new ApiError(500, "The requests could not be loaded.");
  return data ?? [];
});
