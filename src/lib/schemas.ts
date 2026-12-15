import { z } from "zod";

export const STAGE_ENUM = z.enum(["NEW_LEAD","CONTACTED","INTERESTED","QUALIFIED","COUNSELLING_SCHEDULED","COUNSELLING_COMPLETED","APPLICATION_STARTED","APPLICATION_SUBMITTED","ADMISSION_PROCESSING","ADMISSION_CONFIRMED","NOT_INTERESTED","NOT_ELIGIBLE","INVALID_LEAD","CLOSED"]);
export const OUTCOME_ENUM = z.enum(["CONNECTED","NOT_ANSWERED","BUSY","SWITCHED_OFF","WRONG_NUMBER","CALLBACK_REQUESTED","PARENT_DISCUSSION_REQUIRED","MORE_INFORMATION_REQUESTED","WHATSAPP_FOLLOWUP_REQUIRED"]);
export const PRIORITY_ENUM = z.enum(["LOW","MEDIUM","HIGH","URGENT"]);
export const FU_TYPE_ENUM = z.enum(["PHONE_CALL","WHATSAPP_MESSAGE","STUDENT_COUNSELLING","PARENT_COUNSELLING","APPLICATION_REMINDER","DOCUMENT_FOLLOW_UP","ADMISSION_FOLLOW_UP"]);
const text = (max: number) => z.string().trim().max(max);
const isoFuture = z.string().datetime({ offset: true });

export const updateLeadSchema = z.object({
  expected_version: z.number().int().positive().optional(),
  stage: STAGE_ENUM.optional(),
  call_outcome: OUTCOME_ENUM.optional(),
  call_duration: z.number().int().min(0).max(36000).optional(),
  note: text(5000).optional(),
  priority: PRIORITY_ENUM.optional(),
  closure_reason: text(300).optional(),
  follow_up_at: isoFuture.optional(),
  follow_up_type: FU_TYPE_ENUM.optional(),
  follow_up_notes: text(1000).optional(),
  follow_up_priority: PRIORITY_ENUM.optional(),
  complete_follow_up_id: z.string().uuid().optional(),
  fields: z.object({
    full_name: text(120), mobile: text(20), alternate_mobile: text(20), email: z.union([z.literal(""), z.string().trim().email().max(160)]),
    state: text(60), district: text(80), qualification: text(120), stream: text(80), programme: text(80), preferred_language: text(40),
  }).partial().optional(),
});

export const assignSchema = z.object({
  lead_ids: z.array(z.string().uuid()).min(1).max(2000),
  counsellor_id: z.string().uuid().optional(),
  counsellor_ids: z.array(z.string().uuid()).min(1).max(100).optional(),
  reason: text(300).optional(),
}).refine((v) => v.counsellor_id || v.counsellor_ids, { message: "Choose a counsellor" });

export const followUpActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("complete"), note: text(1000).optional() }),
  z.object({ action: z.literal("reschedule"), scheduled_at: isoFuture, reason: text(300).min(3, "Give a reason") }),
  z.object({ action: z.literal("cancel"), reason: text(300).optional() }),
]);

export const manualLeadSchema = z.object({
  full_name: text(120).min(2, "Enter the student's name"),
  mobile: text(20).min(10, "Enter a valid mobile number"),
  alternate_mobile: text(20).optional(), email: z.union([z.literal(""), z.string().trim().email()]).optional(),
  state: text(60).optional(), district: text(80).optional(), qualification: text(120).optional(), programme: text(80).optional(),
  preferred_language: text(40).optional(), campaign_name: text(120).optional(), source_note: text(120).optional(),
  priority: PRIORITY_ENUM.optional(), consent: z.boolean(), assign_to: z.string().uuid().optional(),
});

export const applicationSchema = z.object({
  started: z.boolean().optional(), submitted: z.boolean().optional(), reference_number: text(60).optional(), programme: text(80).optional(),
  document_status: z.enum(["NOT_STARTED","PENDING","VERIFIED","REJECTED"]).optional(),
  eligibility_status: z.enum(["NOT_STARTED","PENDING","VERIFIED","REJECTED"]).optional(),
  fee_status: z.enum(["NOT_STARTED","PENDING","VERIFIED","REJECTED"]).optional(),
});

/** The exact payload the existing SRU landing page sends (see sruraipur/src/lib/leads/types.ts → LeadPayload). */
export const websiteLeadSchema = z.object({
  source: z.literal("website").optional(),
  submission_id: z.string().min(8).max(100),
  enquiry_type: z.enum(["admission_enquiry","course_enquiry","scholarship_enquiry","brochure_request","counselling_request","parent_enquiry"]).catch("admission_enquiry"),
  student_name: text(160).default(""),
  mobile_number: text(30).default(""),
  email: text(200).default(""),
  state: text(80).default(""), city_or_district: text(120).default(""),
  qualification: text(160).default(""), interested_program: text(120).default(""),
  admission_year: z.union([z.string(), z.number()]).transform(String).default("2027"),
  preferred_language: text(40).default(""), preferred_call_time: text(60).default(""), previous_percentage: text(20).default(""),
  consent: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === "true" || v === "on" || v === "yes").default(false),
  consent_text: text(2000).optional(), consent_text_version: text(40).default(""),
  utm_source: text(120).default(""), utm_medium: text(120).default(""), utm_campaign: text(200).default(""), utm_content: text(200).default(""), utm_term: text(200).default(""),
  page_url: text(500).default(""), referrer: text(500).default(""), submission_timestamp: text(40).optional(),
  _gotcha: z.string().optional(),
}).passthrough();

export const counsellorCreateSchema = z.object({
  full_name: text(120).min(2), email: z.string().trim().toLowerCase().email(), phone: text(20).optional(),
  daily_capacity: z.number().int().min(0).max(1000).default(50),
  mode: z.enum(["invite", "password"]).default("invite"),
  password: z.string().min(10).max(72).regex(/[A-Za-z]/).regex(/\d/).optional(),
}).refine((v) => v.mode === "invite" || !!v.password, { message: "A temporary password is required", path: ["password"] });

export const counsellorPatchSchema = z.object({
  full_name: text(120).optional(), phone: text(20).optional(), is_active: z.boolean().optional(), is_available: z.boolean().optional(), daily_capacity: z.number().int().min(0).max(1000).optional(),
});
