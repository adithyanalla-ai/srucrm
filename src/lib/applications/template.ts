/**
 * SRU Admission Application Form 2027–28 — the single source of truth for the online wizard, the validation rules and the PDF field map.
 * Everything here was read from the AcroForm of public/documents/admission-application-2027-28.pdf (field names, radio export values,
 * checkbox on-values and the printed labels). Nothing is invented: a field that is not in the PDF is not in this file.
 * Data keys equal the PDF field names wherever a field maps 1:1; the few that do not are documented in PDF_MAP below.
 */
export const TEMPLATE_VERSION = "SRU-ADM-2027-28.v1";
export const ACADEMIC_SESSION = "2027-28";
export const BLANK_FORM_URL = "/api/applications/template"; // server-generated download (creates no record)
export const TEMPLATE_PATH = "documents/admission-application-2027-28.pdf";
export const TEMPLATE_FILENAME = "SRU_Admission_Application_Form_2027-28_Fillable.pdf";

export type Opt = { v: string; l: string };
export type FieldKind = "text" | "radio" | "date" | "tel" | "email" | "programme" | "state" | "district" | "checkbox" | "multi";
export interface FieldDef {
  name: string; label: string; kind: FieldKind; options?: Opt[]; optional?: boolean; maxLen?: number; hint?: string;
  /** Shown/required only when this returns true (conditional field). */
  when?: (d: AppData) => boolean; step: number; section: string; placeholder?: string; half?: boolean;
}
export type AppData = Record<string, string | boolean | string[] | undefined>;

const o = (...p: [string, string][]): Opt[] => p.map(([v, l]) => ({ v, l }));

export const OPT = {
  programme_level: o(["DIPLOMA", "Diploma"], ["UG", "Undergraduate"], ["PG", "Postgraduate"], ["DOCTORAL", "Doctoral"], ["OTHER", "Other"]),
  faculty: o(["ENGG_TECH", "Engineering & Technology"], ["COMP_APPS", "Computer Applications"], ["MANAGEMENT", "Management"], ["COMMERCE", "Commerce"], ["SCIENCE", "Science"], ["PHARMACY", "Pharmacy"], ["EDUCATION", "Education"], ["ARTS_HUM", "Arts & Humanities"], ["OPTOM_ALLIED", "Optometry / Allied Health Sciences"], ["YOGA", "Yoga"], ["OTHER", "Other"]),
  admission_entry: o(["FIRST_YEAR", "First Year"], ["LATERAL", "Lateral Entry"], ["OTHER", "Other"]),
  nationality: o(["INDIAN", "Indian"], ["OTHER", "Other"]),
  gender: o(["MALE", "Male"], ["FEMALE", "Female"], ["OTHER", "Other"], ["NA", "Prefer not to say"]),
  category: o(["GENERAL", "General"], ["OBC", "OBC"], ["SC", "SC"], ["ST", "ST"], ["EWS", "EWS"], ["OTHER", "Other"]),
  preferred_language: o(["ENGLISH", "English"], ["HINDI", "Hindi"], ["TELUGU", "Telugu"], ["CHHATTISGARHI", "Chhattisgarhi"], ["ODIA", "Odia"], ["MARATHI", "Marathi"], ["OTHER", "Other"]),
  permanent_address: o(["SAME", "Same as correspondence address"], ["DIFFERENT", "Different — provide details"]),
  guardian_relationship: o(["FATHER", "Father"], ["MOTHER", "Mother"], ["GUARDIAN", "Guardian"], ["OTHER", "Other"]),
  guardian_occupation: o(["GOVT", "Government Employee"], ["PRIVATE", "Private Employee"], ["BUSINESS", "Business / Self-employed"], ["AGRI", "Agriculture"], ["HOMEMAKER", "Homemaker"], ["RETIRED", "Retired"], ["OTHER", "Other"], ["NO_DISCLOSE", "Prefer not to disclose"]),
  highest_qualification: o(["CLASS10", "Class 10"], ["CLASS12", "Class 12 / Intermediate"], ["ITI", "ITI"], ["DIPLOMA", "Diploma"], ["UG_DEGREE", "Undergraduate Degree"], ["PG_DEGREE", "Postgraduate Degree"], ["OTHER", "Other"]),
  academic_stream: o(["SCI_PCM", "Science — PCM"], ["SCI_PCB", "Science — PCB"], ["COMMERCE", "Commerce"], ["ARTS_HUM", "Arts / Humanities"], ["VOCATIONAL", "Vocational"], ["OTHER", "Other"]),
  academic_status: o(["PASSED", "Passed"], ["APPEARING", "Appearing"], ["AWAITING", "Awaiting Results"]),
  entrance_status: o(["APPEARED", "Appeared"], ["NOT_APPEARED", "Not Appeared"], ["RESULT_AWAITED", "Result Awaited"], ["NA", "Not Applicable"]),
  scholarship_interest: o(["YES", "Yes"], ["NO", "No"], ["NOT_DECIDED", "Not Decided"]),
  hostel: o(["REQUIRED", "Required"], ["NOT_REQUIRED", "Not Required"], ["NOT_DECIDED", "Not Decided"]),
  transport: o(["REQUIRED", "Required"], ["NOT_REQUIRED", "Not Required"], ["NOT_DECIDED", "Not Decided"]),
  accessibility_assistance: o(["REQUIRED", "Required"], ["NOT_REQUIRED", "Not Required"]),
  source_of_enquiry: o(["instagram", "Instagram"], ["facebook", "Facebook"], ["google", "Google / Online Search"], ["website", "University Website"], ["whatsapp", "WhatsApp"], ["expo", "Education Expo"], ["school_visit", "School / College Visit"], ["friends_family", "Friends / Family"], ["counsellor", "Admission Counsellor"], ["student_referral", "Existing Student Referral"], ["other", "Other"]),
  doc_checklist: o(["photo", "Passport-size photograph"], ["class10", "Class 10 marksheet"], ["class12", "Class 12 marksheet"], ["diploma_degree", "Diploma / Degree marksheets, if applicable"], ["tc", "Transfer Certificate, if required"], ["migration", "Migration Certificate, if required"], ["id", "Identity proof, if required"], ["category", "Category certificate, if applicable"], ["entrance", "Entrance examination scorecard, if applicable"], ["other", "Other programme-specific documents"]),
  office_eligibility: o(["PENDING", "Pending"], ["ELIGIBLE", "Eligible"], ["NOT_ELIGIBLE", "Not Eligible"]),
  office_doc_verification: o(["PENDING", "Pending"], ["INCOMPLETE", "Incomplete"], ["VERIFIED", "Verified"]),
  office_fee: o(["NA", "Not Applicable"], ["PENDING", "Pending"], ["RECEIVED", "Received"]),
  office_status: o(["RECEIVED", "Received"], ["UNDER_REVIEW", "Under Review"], ["APPROVED", "Approved"], ["REJECTED", "Rejected"], ["WITHDRAWN", "Withdrawn"]),
} as const;

export const STEPS = [
  { n: 1, title: "Programme selection", sub: "Section 01 — Programme preference" },
  { n: 2, title: "Personal details", sub: "Section 02 — Student personal details" },
  { n: 3, title: "Residential and guardian details", sub: "Sections 03 and 04" },
  { n: 4, title: "Academic qualifications", sub: "Section 05 — Academic qualifications" },
  { n: 5, title: "Student services and documents", sub: "Sections 06, 07 and 08" },
  { n: 6, title: "Declaration and review", sub: "Section 09 — Applicant declaration" },
] as const;

const f = (step: number, section: string, name: string, label: string, kind: FieldKind, x: Partial<FieldDef> = {}): FieldDef => ({ name, label, kind, step, section, ...x });
const isOther = (k: string, v = "OTHER") => (d: AppData) => d[k] === v;

/** Qualification table rows, in the PDF's order. `levels` = highest-qualification values for which the row is relevant. */
export const QUAL_ROWS = [
  { key: "q10", label: "Class 10", relevant: ["CLASS10", "CLASS12", "ITI", "DIPLOMA", "UG_DEGREE", "PG_DEGREE"], highest: ["CLASS10"] },
  { key: "q12", label: "Class 12 / Intermediate", relevant: ["CLASS12", "UG_DEGREE", "PG_DEGREE"], highest: ["CLASS12"] },
  { key: "qdip", label: "Diploma", relevant: ["DIPLOMA"], highest: ["DIPLOMA", "ITI"] },
  { key: "qug", label: "Undergraduate", relevant: ["UG_DEGREE", "PG_DEGREE"], highest: ["UG_DEGREE"] },
  { key: "qpg", label: "Postgraduate", relevant: ["PG_DEGREE"], highest: ["PG_DEGREE"] },
] as const;
export const qualRowRelevant = (d: AppData, key: string) => { const h = String(d.highest_qualification ?? ""); const r = QUAL_ROWS.find((x) => x.key === key)!; return h === "OTHER" || (r.relevant as readonly string[]).includes(h); };
/** The row describing the qualification the student currently holds/awaits (its marks may be blank until results are out). */
const isHighestRow = (d: AppData, key: string) => (QUAL_ROWS.find((x) => x.key === key)!.highest as readonly string[]).includes(String(d.highest_qualification ?? ""));

export const FIELDS: FieldDef[] = [
  f(1, "01", "programme_level", "Programme level", "radio", { options: [...OPT.programme_level] }),
  f(1, "01", "faculty", "Faculty / discipline", "radio", { options: [...OPT.faculty] }),
  f(1, "01", "faculty_other", "Other faculty", "text", { when: isOther("faculty"), maxLen: 40 }),
  f(1, "01", "programme_applied", "Programme applied for", "programme", { maxLen: 80, half: true }),
  f(1, "01", "specialisation", "Specialisation / branch", "text", { maxLen: 80, half: true }),
  f(1, "01", "alt_programme", "Alternative programme preference", "programme", { optional: true, maxLen: 120 }),
  f(1, "01", "admission_entry", "Admission entry (where applicable)", "radio", { options: [...OPT.admission_entry], optional: true }),

  f(2, "02", "full_name", "Full name", "text", { maxLen: 100, hint: "As on your Class 10 certificate. Printed in capital letters." }),
  f(2, "02", "dob", "Date of birth", "date", { half: true }),
  f(2, "02", "full_name_regional", "Name in regional script", "text", { optional: true, maxLen: 100, half: true, hint: "Optional. Hindi, Telugu, Odia and other scripts are supported." }),
  f(2, "02", "nationality", "Nationality", "radio", { options: [...OPT.nationality] }),
  f(2, "02", "nationality_other", "Other nationality", "text", { when: isOther("nationality"), maxLen: 24 }),
  f(2, "02", "gender", "Gender (where required)", "radio", { options: [...OPT.gender], optional: true }),
  f(2, "02", "category", "Category (where required)", "radio", { options: [...OPT.category], optional: true }),
  f(2, "02", "mobile", "Mobile number", "tel", { maxLen: 10, half: true }),
  f(2, "02", "alternate_mobile", "Alternate mobile", "tel", { optional: true, maxLen: 10, half: true }),
  f(2, "02", "whatsapp_same_as_mobile", "WhatsApp number is the same as mobile number", "checkbox", { optional: true }),
  f(2, "02", "whatsapp", "WhatsApp number", "tel", { optional: true, maxLen: 10, when: (d) => d.whatsapp_same_as_mobile !== true }),
  f(2, "02", "email", "Email address", "email", { maxLen: 120 }),
  f(2, "02", "preferred_language", "Preferred communication language", "radio", { options: [...OPT.preferred_language] }),
  f(2, "02", "preferred_language_other", "Other language", "text", { when: isOther("preferred_language"), maxLen: 24 }),

  f(3, "03", "address_line", "House No. / Street / Locality", "text", { maxLen: 160 }),
  f(3, "03", "city_village", "City / Village", "text", { maxLen: 80, half: true }),
  f(3, "03", "district", "District", "district", { maxLen: 80, half: true }),
  f(3, "03", "state", "State", "state", { maxLen: 60, half: true }),
  f(3, "03", "pin_code", "PIN code", "tel", { maxLen: 6, half: true }),
  f(3, "03", "permanent_address", "Permanent address", "radio", { options: [...OPT.permanent_address] }),
  f(3, "03", "permanent_address_other", "Permanent address", "text", { when: isOther("permanent_address", "DIFFERENT"), maxLen: 100 }),
  f(3, "03", "permanent_address_line2", "Permanent address (continued)", "text", { optional: true, when: isOther("permanent_address", "DIFFERENT"), maxLen: 160 }),
  f(3, "04", "guardian_name", "Parent / guardian name", "text", { maxLen: 100, half: true }),
  f(3, "04", "guardian_mobile", "Contact number", "tel", { maxLen: 10, half: true }),
  f(3, "04", "guardian_relationship", "Relationship", "radio", { options: [...OPT.guardian_relationship] }),
  f(3, "04", "guardian_occupation", "Occupation", "radio", { options: [...OPT.guardian_occupation], optional: true }),

  f(4, "05", "highest_qualification", "Highest qualification", "radio", { options: [...OPT.highest_qualification] }),
  f(4, "05", "academic_stream", "Academic stream", "radio", { options: [...OPT.academic_stream] }),
  f(4, "05", "academic_status", "Current academic status", "radio", { options: [...OPT.academic_status] }),
  f(4, "05", "entrance_status", "Entrance examination", "radio", { options: [...OPT.entrance_status] }),
  f(4, "05", "entrance_exam_name", "Examination name", "text", { maxLen: 60, half: true, when: (d) => d.entrance_status === "APPEARED" || d.entrance_status === "RESULT_AWAITED" }),
  f(4, "05", "entrance_score", "Score / rank", "text", { maxLen: 60, half: true, optional: true, when: (d) => d.entrance_status === "APPEARED" || d.entrance_status === "RESULT_AWAITED" }),

  f(5, "06", "scholarship_interest", "Interested in scholarship information?", "radio", { options: [...OPT.scholarship_interest] }),
  f(5, "06", "hostel", "Hostel accommodation", "radio", { options: [...OPT.hostel] }),
  f(5, "06", "transport", "Transport information", "radio", { options: [...OPT.transport] }),
  f(5, "06", "accessibility_assistance", "Additional assistance / accessibility requirements", "radio", { options: [...OPT.accessibility_assistance] }),
  f(5, "06", "accessibility_details", "Details", "text", { optional: true, maxLen: 120 }),
  f(5, "07", "source_of_enquiry", "How did you hear about SRU University? (multiple selections allowed)", "multi", { options: [...OPT.source_of_enquiry], optional: true }),
  f(5, "08", "doc_checklist", "Documents enclosed with this application", "multi", { options: [...OPT.doc_checklist], optional: true }),

  f(6, "09", "declaration_confirmed", "I confirm the accuracy of the information provided and acknowledge the university's applicable admission privacy notice.", "checkbox"),
  f(6, "09", "consent_whatsapp", "I agree to receive promotional WhatsApp communications.", "checkbox", { optional: true }),
  f(6, "09", "consent_phone", "I agree to receive promotional telephone communications.", "checkbox", { optional: true }),
  f(6, "09", "consent_email", "I agree to receive promotional email communications.", "checkbox", { optional: true }),
];

// qualification table cells are generated from QUAL_ROWS so the wizard, validation and PDF share them
export const QUAL_FIELDS: { name: string; row: string; col: "board" | "year" | "score" }[] = QUAL_ROWS.flatMap((r) => (["board", "year", "score"] as const).map((c) => ({ name: `${r.key}_${c}`, row: r.key, col: c })));

export const FIELD_BY_NAME = new Map(FIELDS.map((x) => [x.name, x]));
/** Every key an application's form data may hold (anything else is rejected/stripped by the API). */
export const ALLOWED_KEYS = new Set<string>([...FIELDS.map((x) => x.name), ...QUAL_FIELDS.map((x) => x.name)]);
/** Optional office-use inputs are not part of the applicant's data and are never accepted from the wizard. */

const DIGITS10 = /^[0-9]{10}$/;
export type Problems = Record<string, string>;

const blank = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);

/** Validate one step (or the whole form when step is omitted). Required unless marked optional in the PDF ("optional", "where required", "where applicable"). */
export function validateApplication(d: AppData, step?: number): Problems {
  const p: Problems = {};
  for (const x of FIELDS) {
    if (step && x.step !== step) continue;
    if (x.when && !x.when(d)) continue;
    const v = d[x.name];
    if (x.kind === "checkbox") { if (!x.optional && v !== true) p[x.name] = "Please confirm to continue."; continue; }
    if (x.optional && blank(v)) continue;
    if (blank(v)) { p[x.name] = x.kind === "radio" || x.kind === "multi" ? "Please choose an option." : "This field is required."; continue; }
    const s = String(v);
    if (x.kind === "tel" && x.name !== "pin_code" && !DIGITS10.test(s)) p[x.name] = "Enter a 10-digit mobile number.";
    else if (x.name === "pin_code" && !/^[0-9]{6}$/.test(s)) p[x.name] = "Enter a 6-digit PIN code.";
    else if (x.kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) p[x.name] = "Enter a valid email address.";
    else if (x.kind === "date") { const t = Date.parse(s); const now = Date.now(); if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(t)) p[x.name] = "Choose a valid date."; else if (t > now || t < Date.UTC(1940, 0, 1)) p[x.name] = "Date of birth is not in a valid range."; }
    else if (x.maxLen && s.length > x.maxLen) p[x.name] = `At most ${x.maxLen} characters.`;
  }
  if (!step || step === 2) { if (d.whatsapp_same_as_mobile !== true && !blank(d.whatsapp) && !DIGITS10.test(String(d.whatsapp))) p.whatsapp = "Enter a 10-digit mobile number."; }
  if (!step || step === 4) {
    const status = String(d.academic_status ?? "");
    for (const r of QUAL_ROWS) {
      if (!qualRowRelevant(d, r.key) || d.highest_qualification === "OTHER") continue;
      const board = d[`${r.key}_board`], year = d[`${r.key}_year`], score = d[`${r.key}_score`];
      const mine = isHighestRow(d, r.key) && status !== "PASSED";                     // results not out yet: marks may stay blank
      if (blank(board)) p[`${r.key}_board`] = "Board / university is required.";
      if (blank(year)) p[`${r.key}_year`] = "Passing year is required."; else if (!/^\d{4}$/.test(String(year))) p[`${r.key}_year`] = "Enter a 4-digit year.";
      if (blank(score) && !mine) p[`${r.key}_score`] = "Percentage / CGPA is required.";
    }
    for (const q of QUAL_FIELDS) { const v = d[q.name]; if (!blank(v) && String(v).length > 60) p[q.name] = "At most 60 characters."; }
  }
  return p;
}

/** Share of the mandatory (and currently applicable) fields that are filled in, 0–100. */
export function completionPercent(d: AppData): number {
  let total = 0, done = 0;
  for (const x of FIELDS) { if (x.optional || (x.when && !x.when(d))) continue; total++; const v = d[x.name]; if (x.kind === "checkbox" ? v === true : !blank(v)) done++; }
  for (const r of QUAL_ROWS) { if (!qualRowRelevant(d, r.key) || d.highest_qualification === "OTHER") continue; total += 2; if (!blank(d[`${r.key}_board`])) done++; if (!blank(d[`${r.key}_year`])) done++; }
  return total ? Math.min(100, Math.round((done / total) * 100)) : 0;
}

/** First step containing a problem (to jump the user there from the review screen). */
export function firstProblemStep(p: Problems): number | null {
  const steps = Object.keys(p).map((k) => FIELD_BY_NAME.get(k)?.step ?? (QUAL_FIELDS.some((q) => q.name === k) ? 4 : 1));
  return steps.length ? Math.min(...steps) : null;
}

// ───────────────────────────── document requirements (Section 08) ─────────────────────────────
export const DOC_KINDS = [
  { kind: "PHOTO", label: "Passport-size photograph", checklist: "photo", hint: "35 × 45 mm, recent. JPG or PNG." },
  { kind: "CLASS10", label: "Class 10 marksheet", checklist: "class10" },
  { kind: "CLASS12", label: "Class 12 marksheet", checklist: "class12" },
  { kind: "DIPLOMA_DEGREE", label: "Diploma / Degree marksheets (if applicable)", checklist: "diploma_degree" },
  { kind: "TC", label: "Transfer Certificate (if required)", checklist: "tc" },
  { kind: "MIGRATION", label: "Migration Certificate (if required)", checklist: "migration" },
  { kind: "ID_PROOF", label: "Identity proof (if required)", checklist: "id" },
  { kind: "CATEGORY_CERT", label: "Category certificate (if applicable)", checklist: "category" },
  { kind: "ENTRANCE_SCORECARD", label: "Entrance examination scorecard (if applicable)", checklist: "entrance" },
  { kind: "OTHER", label: "Other programme-specific documents", checklist: "other" },
] as const;
export const COMPLETED_FORM_KIND = "COMPLETED_FORM";
export const ALL_DOC_KINDS: string[] = [...DOC_KINDS.map((x) => x.kind), COMPLETED_FORM_KIND];
export const DOC_LABEL: Record<string, string> = { ...Object.fromEntries(DOC_KINDS.map((x) => [x.kind, x.label])), [COMPLETED_FORM_KIND]: "Completed application form (offline copy)" };
export const ALLOWED_MIME = ["application/pdf", "image/jpeg", "image/png"] as const;
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;          // Vercel serverless request bodies are limited to 4.5 MB, so 4 MB per file

// ───────────────────────────── statuses ─────────────────────────────
export const APP_STATUS_LABEL: Record<string, string> = {
  DRAFT: "Draft", AWAITING_FORM: "Awaiting completed form", SUBMITTED: "Submitted", FORM_RECEIVED: "Form received", DOCUMENTS_PENDING: "Documents pending",
  UNDER_REVIEW: "Under review", APPROVED: "Approved", REJECTED: "Rejected", WITHDRAWN: "Cancelled", TRACKED: "Tracked (manual)",
};
/** Statuses that count as a submitted application (online submitted or offline form received) and everything after. */
export const SUBMITTED_STATUSES = ["SUBMITTED", "FORM_RECEIVED", "DOCUMENTS_PENDING", "UNDER_REVIEW", "APPROVED", "REJECTED"];
export const OFFLINE_STATUS_ORDER = ["AWAITING_FORM", "FORM_RECEIVED", "DOCUMENTS_PENDING", "UNDER_REVIEW", "APPROVED", "REJECTED", "WITHDRAWN"];

// ───────────────────────────── PDF map (versioned) ─────────────────────────────
/**
 * How CRM data becomes AcroForm values. `text` fields are written as typed; `radio` fields select the export value equal to the stored value;
 * `checkbox` fields are checked when the stored value is true. Names that are NOT 1:1 are listed in `derived`.
 */
export const PDF_MAP = {
  version: TEMPLATE_VERSION,
  text: ["programme_applied", "specialisation", "alt_programme", "faculty_other", "full_name", "full_name_regional", "nationality_other", "mobile", "alternate_mobile", "whatsapp", "email", "preferred_language_other", "address_line", "city_village", "district", "state", "pin_code", "permanent_address_other", "permanent_address_line2", "guardian_name", "guardian_mobile", ...QUAL_FIELDS.map((q) => q.name), "entrance_exam_name", "entrance_score", "accessibility_details"] as string[],
  radio: ["programme_level", "faculty", "admission_entry", "nationality", "gender", "category", "preferred_language", "permanent_address", "guardian_relationship", "guardian_occupation", "highest_qualification", "academic_stream", "academic_status", "entrance_status", "scholarship_interest", "hostel", "transport", "accessibility_assistance"] as string[],
  checkbox: ["whatsapp_same_as_mobile", "declaration_confirmed", "consent_whatsapp", "consent_phone", "consent_email"] as string[],
  derived: {
    application_no: "applications.reference_number (also application_no_footer_p1, application_no_p2, application_no_footer_p2)",
    application_date: "applications.created_at, DD/MM/YYYY (Asia/Kolkata)",
    "dob_dd / dob_mm / dob_yyyy": "dob (ISO date)", applicant_name_p2: "full_name",
    "source_of_enquiry_<x>": "source_of_enquiry[] (instagram, facebook, google, website, whatsapp, expo, school_visit, friends_family, counsellor, student_referral, other)",
    "doc_<x>": "doc_checklist[] ∪ uploaded documents (photo→doc_photo, class10, class12, diploma_degree, tc, migration, id, category, entrance, other)",
    office_counsellor: "assigned counsellor (CRM)", office_status: "application status (never APPROVED/REJECTED unless an administrator set it)",
    "office_eligibility / office_doc_verification / office_fee / office_payment_ref / office_remarks / office_verified_by / office_date": "administrator review record",
  } as Record<string, string>,
  /** Deliberately never filled: wet signatures and the office signature (no fabricated signatures or approvals). */
  neverFilled: ["applicant_signature", "guardian_signature", "declaration_date", "office_signature"] as string[],
};
