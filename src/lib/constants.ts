import { PRODUCT } from "@/lib/brand";
export type Stage =
  | "NEW_LEAD" | "CONTACTED" | "INTERESTED" | "QUALIFIED" | "COUNSELLING_SCHEDULED" | "COUNSELLING_COMPLETED"
  | "APPLICATION_STARTED" | "APPLICATION_SUBMITTED" | "ADMISSION_PROCESSING" | "ADMISSION_CONFIRMED"
  | "NOT_INTERESTED" | "NOT_ELIGIBLE" | "INVALID_LEAD" | "CLOSED";
export type Source = "META" | "WEBSITE" | "WHATSAPP" | "MANUAL" | "IMPORT";
export type Role = "ADMIN" | "COUNSELLOR";
export type Priority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type CallOutcome =
  | "CONNECTED" | "NOT_ANSWERED" | "BUSY" | "SWITCHED_OFF" | "WRONG_NUMBER" | "CALLBACK_REQUESTED"
  | "PARENT_DISCUSSION_REQUIRED" | "MORE_INFORMATION_REQUESTED" | "WHATSAPP_FOLLOWUP_REQUIRED";
export type FollowUpType =
  | "PHONE_CALL" | "WHATSAPP_MESSAGE" | "STUDENT_COUNSELLING" | "PARENT_COUNSELLING"
  | "APPLICATION_REMINDER" | "DOCUMENT_FOLLOW_UP" | "ADMISSION_FOLLOW_UP";

/** tone → Tailwind classes (semantic colours from the SRU brand kit) */
export const TONES = {
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
  info: "bg-blue-50 text-info ring-blue-200",
  warn: "bg-amber-50 text-warn ring-amber-200",
  ok: "bg-green-50 text-ok ring-green-200",
  danger: "bg-red-50 text-danger ring-red-200",
  orange: "bg-brand-cream text-[#B45309] ring-orange-200",
  gold: "bg-yellow-50 text-[#92400E] ring-yellow-200",
  purple: "bg-violet-50 text-violet-700 ring-violet-200",
} as const;
export type Tone = keyof typeof TONES;

export const STAGES: { value: Stage; label: string; tone: Tone }[] = [
  { value: "NEW_LEAD", label: "New Lead", tone: "info" },
  { value: "CONTACTED", label: "Contacted", tone: "neutral" },
  { value: "INTERESTED", label: "Interested", tone: "ok" },
  { value: "QUALIFIED", label: "Qualified", tone: "ok" },
  { value: "COUNSELLING_SCHEDULED", label: "Counselling Scheduled", tone: "purple" },
  { value: "COUNSELLING_COMPLETED", label: "Counselling Completed", tone: "purple" },
  { value: "APPLICATION_STARTED", label: "Application Started", tone: "orange" },
  { value: "APPLICATION_SUBMITTED", label: "Application Submitted", tone: "orange" },
  { value: "ADMISSION_PROCESSING", label: "Admission Processing", tone: "gold" },
  { value: "ADMISSION_CONFIRMED", label: "Admission Confirmed", tone: "ok" },
  { value: "NOT_INTERESTED", label: "Not Interested", tone: "danger" },
  { value: "NOT_ELIGIBLE", label: "Not Eligible", tone: "danger" },
  { value: "INVALID_LEAD", label: "Invalid Lead", tone: "danger" },
  { value: "CLOSED", label: "Closed", tone: "neutral" },
];
export const STAGE_MAP = Object.fromEntries(STAGES.map((s) => [s.value, s])) as Record<Stage, (typeof STAGES)[number]>;
export const CLOSED_STAGES: Stage[] = ["NOT_INTERESTED", "NOT_ELIGIBLE", "INVALID_LEAD", "CLOSED"];
export const isClosed = (s: Stage) => CLOSED_STAGES.includes(s);

export const OUTCOMES: { value: CallOutcome; label: string; tone: Tone }[] = [
  { value: "CONNECTED", label: "Connected", tone: "ok" },
  { value: "NOT_ANSWERED", label: "Not Answered", tone: "warn" },
  { value: "BUSY", label: "Busy", tone: "warn" },
  { value: "SWITCHED_OFF", label: "Switched Off", tone: "warn" },
  { value: "WRONG_NUMBER", label: "Wrong Number", tone: "danger" },
  { value: "CALLBACK_REQUESTED", label: "Callback Requested", tone: "info" },
  { value: "PARENT_DISCUSSION_REQUIRED", label: "Parent Discussion Required", tone: "purple" },
  { value: "MORE_INFORMATION_REQUESTED", label: "More Information Requested", tone: "info" },
  { value: "WHATSAPP_FOLLOWUP_REQUIRED", label: "WhatsApp Follow-up Required", tone: "ok" },
];
export const OUTCOME_MAP = Object.fromEntries(OUTCOMES.map((o) => [o.value, o])) as Record<CallOutcome, (typeof OUTCOMES)[number]>;

export const SOURCES: { value: Source; label: string; cls: string }[] = [
  { value: "META", label: "Meta", cls: "bg-blue-50 text-blue-700 ring-blue-200" },
  { value: "WEBSITE", label: "Website", cls: "bg-brand-cream text-[#B45309] ring-orange-200" },
  { value: "WHATSAPP", label: "WhatsApp", cls: "bg-green-50 text-green-700 ring-green-200" },
  { value: "MANUAL", label: "Manual", cls: "bg-slate-100 text-slate-700 ring-slate-200" },
  { value: "IMPORT", label: "Import", cls: "bg-slate-100 text-slate-700 ring-slate-200" },
];
export const SOURCE_MAP = Object.fromEntries(SOURCES.map((s) => [s.value, s])) as Record<Source, (typeof SOURCES)[number]>;
export const SOURCE_COLORS: Record<string, string> = {
  META: "#2563EB", FACEBOOK: "#2563EB", INSTAGRAM: "#C92026", META_OTHER: "#60A5FA", WEBSITE: "#F58220", WHATSAPP: "#16A34A", MANUAL: "#98A2B3", IMPORT: "#667085",
};
export const ANALYTICS_SOURCE_LABELS: Record<string, string> = {
  FACEBOOK: "Facebook Lead Ads", INSTAGRAM: "Instagram Lead Ads", META_OTHER: "Meta (platform not reported)", WEBSITE: "Website", WHATSAPP: "WhatsApp", MANUAL: "Manual Leads", IMPORT: "Offline Imports",
};

export const PRIORITIES: { value: Priority; label: string; tone: Tone }[] = [
  { value: "LOW", label: "Low", tone: "neutral" }, { value: "MEDIUM", label: "Medium", tone: "info" },
  { value: "HIGH", label: "High", tone: "warn" }, { value: "URGENT", label: "Urgent", tone: "danger" },
];
export const PRIORITY_MAP = Object.fromEntries(PRIORITIES.map((p) => [p.value, p])) as Record<Priority, (typeof PRIORITIES)[number]>;

export const FOLLOW_UP_TYPES: { value: FollowUpType; label: string }[] = [
  { value: "PHONE_CALL", label: "Phone Call" }, { value: "WHATSAPP_MESSAGE", label: "WhatsApp Message" },
  { value: "STUDENT_COUNSELLING", label: "Student Counselling" }, { value: "PARENT_COUNSELLING", label: "Parent Counselling" },
  { value: "APPLICATION_REMINDER", label: "Application Reminder" }, { value: "DOCUMENT_FOLLOW_UP", label: "Document Follow-up" },
  { value: "ADMISSION_FOLLOW_UP", label: "Admission Follow-up" },
];
export const FOLLOW_UP_TYPE_MAP = Object.fromEntries(FOLLOW_UP_TYPES.map((t) => [t.value, t.label])) as Record<FollowUpType, string>;

/** Kanban columns (spec §21). Several stages share a column; the first stage is the drop target default. */
export const PIPELINE_COLUMNS: { key: string; label: string; stages: Stage[]; dropStage: Stage | null }[] = [
  { key: "new", label: "New", stages: ["NEW_LEAD"], dropStage: "NEW_LEAD" },
  { key: "contacted", label: "Contacted", stages: ["CONTACTED"], dropStage: "CONTACTED" },
  { key: "interested", label: "Interested", stages: ["INTERESTED"], dropStage: "INTERESTED" },
  { key: "qualified", label: "Qualified", stages: ["QUALIFIED"], dropStage: "QUALIFIED" },
  { key: "counselling", label: "Counselling", stages: ["COUNSELLING_SCHEDULED", "COUNSELLING_COMPLETED"], dropStage: "COUNSELLING_SCHEDULED" },
  { key: "application", label: "Application", stages: ["APPLICATION_STARTED", "APPLICATION_SUBMITTED"], dropStage: "APPLICATION_STARTED" },
  { key: "processing", label: "Admission Processing", stages: ["ADMISSION_PROCESSING"], dropStage: "ADMISSION_PROCESSING" },
  { key: "confirmed", label: "Confirmed Admission", stages: ["ADMISSION_CONFIRMED"], dropStage: "ADMISSION_CONFIRMED" },
  { key: "closed", label: "Closed", stages: CLOSED_STAGES, dropStage: null },
];

export const PROGRAMMES = ["B.Tech", "M.Tech", "BCA", "MCA", "B.Pharm", "D.Pharm", "B.Optom", "M.Optom", "B.Ed", "M.P.E.S.", "Yoga (UG)", "Yoga (PG)", "Not sure yet"];
export const LANGUAGES = ["English", "Hindi", "Other"];
export const CLOSURE_REASONS = [
  "Joined another university", "Fees too high", "Not interested in programme", "Location not suitable", "Does not meet eligibility",
  "Wrong or invalid number", "Duplicate enquiry", "Not responding after multiple attempts", "Plans to study later", "Other",
];

export const INDIAN_STATES = [
  "Andhra Pradesh","Arunachal Pradesh","Assam","Bihar","Chhattisgarh","Goa","Gujarat","Haryana","Himachal Pradesh","Jharkhand","Karnataka","Kerala",
  "Madhya Pradesh","Maharashtra","Manipur","Meghalaya","Mizoram","Nagaland","Odisha","Punjab","Rajasthan","Sikkim","Tamil Nadu","Telangana","Tripura",
  "Uttar Pradesh","Uttarakhand","West Bengal","Andaman and Nicobar Islands","Chandigarh","Dadra and Nagar Haveli and Daman and Diu","Delhi",
  "Jammu and Kashmir","Ladakh","Lakshadweep","Puducherry",
];

export const TIMEZONE = "Asia/Kolkata";
export const CAMPAIGN_START = process.env.NEXT_PUBLIC_CAMPAIGN_START || "2026-01-01";
export const BRAND = { yellow: PRODUCT.colors.yellow, charcoal: PRODUCT.colors.charcoal, cream: PRODUCT.colors.cream, ivory: PRODUCT.colors.ivory };
