import type { CallOutcome, FollowUpType, Priority, Role, Source, Stage } from "./constants";

export interface Profile { id: string; full_name: string; email: string; phone: string | null; role: Role; is_active: boolean; is_available: boolean; daily_capacity: number }
export interface DirectoryUser { id: string; full_name: string; role: Role; is_active: boolean }

export interface Lead {
  id: string; lead_code: string; full_name: string; mobile: string | null; alternate_mobile: string | null; email: string | null;
  state: string | null; district: string | null; qualification: string | null; stream: string | null; programme: string | null; admission_year: number;
  preferred_language: string | null; acquisition_source: Source; acquisition_platform: string | null; latest_channel: Source;
  campaign_name: string | null; ad_name: string | null; assigned_to: string | null; assigned_at: string | null; stage: Stage;
  latest_call_outcome: CallOutcome | null; priority: Priority; notes: string | null; last_contacted_at: string | null; next_follow_up_at: string | null;
  contact_attempts: number; application_status: string; admission_status: string; closure_reason: string | null; consent_given: boolean; consent_at: string | null;
  total_enquiries: number; needs_review: boolean; is_synthetic: boolean; version: number; created_at: string; updated_at: string;
}
export interface FollowUp {
  id: string; lead_id: string; counsellor_id: string | null; type: FollowUpType; scheduled_at: string; priority: Priority; notes: string | null;
  status: "PENDING" | "COMPLETED" | "CANCELLED"; completed_at: string | null; reschedule_count: number; last_reschedule_reason: string | null;
  leads?: Pick<Lead, "id" | "full_name" | "lead_code" | "mobile" | "programme" | "stage" | "assigned_to"> | null;
}
export interface Activity { id: string; lead_id: string; actor_id: string | null; kind: string; summary: string; metadata: Record<string, unknown>; created_at: string }
export interface Notification { id: string; kind: string; title: string; body: string | null; lead_id: string | null; link: string | null; is_read: boolean; created_at: string }
