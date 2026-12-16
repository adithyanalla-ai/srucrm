/** Column catalogue, alias detection and row normalisation for bulk lead import. Pure functions: shared by the API and the tests. */
import { normaliseIndianMobile } from "@/lib/phone";

export const SOURCE_CATEGORIES = ["Educational Expo", "College Visit", "Offline Enquiry", "Telecalling Database", "Referral", "Bulk Import", "Other"] as const;
export const IMPORT_STAGES = ["NEW_LEAD", "CONTACTED", "INTERESTED", "QUALIFIED", "NOT_INTERESTED", "NOT_ELIGIBLE", "INVALID_LEAD"] as const;
export const PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
export const STAGE_LABELS: Record<string, string> = { NEW_LEAD: "New Lead", CONTACTED: "Contacted", INTERESTED: "Interested", QUALIFIED: "Qualified", NOT_INTERESTED: "Not Interested", NOT_ELIGIBLE: "Not Eligible", INVALID_LEAD: "Invalid Lead" };
export const CONSENT_VALUES = ["Given", "Not given"] as const;
const PROTECTED_STAGES = new Set(["COUNSELLING_SCHEDULED", "COUNSELLING_COMPLETED", "APPLICATION_STARTED", "APPLICATION_SUBMITTED", "ADMISSION_PROCESSING", "ADMISSION_CONFIRMED", "CLOSED"]);

export type FieldKey =
  | "full_name" | "mobile" | "alternate_mobile" | "whatsapp" | "email" | "programme" | "stream" | "qualification" | "passing_year" | "percentage"
  | "state" | "district" | "city" | "institution" | "parent_name" | "parent_mobile" | "lead_source" | "campaign_name" | "stage" | "priority"
  | "assignee" | "remarks" | "consent" | "preferred_language";

export type FieldDef = { key: FieldKey; label: string; required?: boolean; max: number; aliases: string[]; help: string; example: string };
export const FIELDS: FieldDef[] = [
  { key: "full_name", label: "Student Name", required: true, max: 160, help: "Full name. Telugu, Hindi and other scripts are supported.", example: "Sample Student A",
    aliases: ["student name", "name", "candidate name", "full name", "applicant name", "student", "candidate", "lead name", "name of student", "name of the student"] },
  { key: "mobile", label: "Mobile Number", required: true, max: 40, help: "10-digit Indian mobile. +91, spaces and hyphens are accepted.", example: "9000000001",
    aliases: ["mobile number", "mobile", "phone", "phone number", "contact number", "contact", "mobile no", "mobile no.", "phone no", "cell", "primary mobile", "student mobile", "student mobile number", "contact no"] },
  { key: "alternate_mobile", label: "Alternate Mobile", max: 40, help: "A second number for the student.", example: "9000000002",
    aliases: ["alternate mobile", "alternate number", "alternate phone", "alt mobile", "alternate contact", "secondary mobile", "other mobile", "alt phone", "alternative mobile", "alternative number"] },
  { key: "whatsapp", label: "WhatsApp Number", max: 40, help: "Stored on the profile. Importing never sends a WhatsApp message.", example: "9000000001",
    aliases: ["whatsapp number", "whatsapp", "whatsapp no", "whatsapp mobile", "wa number"] },
  { key: "email", label: "Email", max: 200, help: "Valid e-mail address.", example: "student.a@example.com",
    aliases: ["email", "email id", "e-mail", "email address", "mail id", "mail", "emailid"] },
  { key: "programme", label: "Course Interested", max: 120, help: "Programme the student asked about.", example: "B.Tech",
    aliases: ["course interested", "course", "program", "programme", "course name", "interested course", "course interested in", "program interested", "programme interested", "course applied"] },
  { key: "stream", label: "Specialisation", max: 80, help: "Branch / specialisation.", example: "Computer Science",
    aliases: ["specialisation", "specialization", "branch", "stream", "department", "specialisation interested"] },
  { key: "qualification", label: "Qualification", max: 160, help: "Highest qualification.", example: "12th (Intermediate)",
    aliases: ["qualification", "highest qualification", "education", "last qualification", "education qualification", "educational qualification"] },
  { key: "passing_year", label: "Passing Year", max: 10, help: "Year of passing, e.g. 2026.", example: "2026",
    aliases: ["passing year", "year of passing", "pass out year", "passout year", "year passed", "graduation year", "yop"] },
  { key: "percentage", label: "Percentage", max: 10, help: "Marks as a percentage, 0-100.", example: "78.5",
    aliases: ["percentage", "marks", "percent", "score", "marks percentage", "last percentage", "aggregate"] },
  { key: "state", label: "State", max: 80, help: "State.", example: "Telangana", aliases: ["state", "province", "student state"] },
  { key: "district", label: "District", max: 120, help: "District.", example: "Hyderabad", aliases: ["district", "dist", "student district"] },
  { key: "city", label: "City", max: 120, help: "City / town (stored on the profile).", example: "Secunderabad", aliases: ["city", "town", "place", "location", "village", "area"] },
  { key: "institution", label: "College / School", max: 200, help: "Current or last institution (stored on the profile).", example: "Sample Junior College",
    aliases: ["college / school", "college", "school", "college name", "school name", "institution", "institute", "college/school", "current college", "last college", "last school"] },
  { key: "parent_name", label: "Parent Name", max: 160, help: "Parent / guardian name (stored on the profile).", example: "Sample Parent",
    aliases: ["parent name", "father name", "father's name", "guardian name", "mother name", "parent", "fathers name", "parent / guardian name"] },
  { key: "parent_mobile", label: "Parent Mobile", max: 40, help: "A parent's number is never used to merge two students.", example: "9000000003",
    aliases: ["parent mobile", "parent phone", "parent contact", "father mobile", "father phone", "father number", "guardian mobile", "parent number", "parent mobile number", "parents mobile"] },
  { key: "lead_source", label: "Lead Source", max: 120, help: "Where this lead came from, in the file's own words (kept on the profile).", example: "Educational Expo",
    aliases: ["lead source", "source", "enquiry source", "source of lead", "lead origin", "referral source"] },
  { key: "campaign_name", label: "Campaign Name", max: 160, help: "Overrides the batch campaign for this row.", example: "Hyderabad Education Expo 2027",
    aliases: ["campaign name", "campaign", "event", "event name", "expo name", "drive name"] },
  { key: "stage", label: "Lead Status", max: 60, help: "New Lead, Contacted, Interested, Qualified, Not Interested, Not Eligible or Invalid Lead. Leave blank for New Lead.", example: "New Lead",
    aliases: ["lead status", "status", "stage", "lead stage", "current status"] },
  { key: "priority", label: "Priority", max: 20, help: "Low, Medium, High or Urgent. Blank = Medium.", example: "Medium", aliases: ["priority", "lead priority"] },
  { key: "assignee", label: "Assigned Counsellor", max: 160, help: "Counsellor name or e-mail. Used only when the batch uses 'assign from the column'.", example: "",
    aliases: ["assigned counsellor", "counsellor", "counselor", "assigned to", "assigned counselor", "owner", "counsellor name", "counsellor email"] },
  { key: "remarks", label: "Remarks", max: 1000, help: "Saved as a note on the lead.", example: "Met at the expo stall",
    aliases: ["remarks", "remark", "notes", "note", "comments", "comment", "description"] },
  { key: "consent", label: "Consent Status", max: 40, help: "Given / Not given. Leave blank if unknown (treated as Not given).", example: "Given",
    aliases: ["consent status", "consent", "consent given", "opt in", "optin", "permission"] },
  { key: "preferred_language", label: "Preferred Language", max: 40, help: "Language for contacting the student.", example: "Telugu", aliases: ["preferred language", "language", "mother tongue", "pref language"] },
];
export const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f])) as Record<FieldKey, FieldDef>;
const compact = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "");

/** header index → field key (or "" = ignore). Each field is claimed at most once. */
export function detectMapping(headers: string[]): Record<string, FieldKey | ""> {
  const out: Record<string, FieldKey | ""> = {}; const taken = new Set<FieldKey>();
  const exact = new Map<string, FieldKey>();
  for (const f of FIELDS) for (const a of [f.label, ...f.aliases]) { const k = compact(a); if (!exact.has(k)) exact.set(k, f.key); }
  headers.forEach((h, i) => { out[String(i)] = ""; const f = exact.get(compact(h)); if (f && !taken.has(f)) { out[String(i)] = f; taken.add(f); } });
  const fuzzy = (h: string): FieldKey | undefined => {   // a few safe contains-rules for unlabelled variants such as "Student Mobile (Primary)"
    const c = compact(h);
    if (/parent|father|mother|guardian/.test(c)) return /mobile|phone|contact|number/.test(c) ? "parent_mobile" : "parent_name";
    if (/whatsapp/.test(c)) return "whatsapp";
    if (/alt|secondary|other/.test(c) && /mobile|phone|contact|number/.test(c)) return "alternate_mobile";
    if (/mobile|phone|contact/.test(c)) return "mobile";
    if (/email|mail/.test(c)) return "email";
    if (/name/.test(c)) return "full_name";
    return undefined;
  };
  headers.forEach((h, i) => { if (out[String(i)] || !h) return; const f = fuzzy(h); if (f && !taken.has(f)) { out[String(i)] = f; taken.add(f); } });
  return out;
}

const clean = (v: string, max: number) => v.normalize("NFC").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f​‎‏‪-‮﻿]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const looksLikeFormula = (v: string) => /^[=@]/.test(v) || /^[+-][^\d\s.(+-]/.test(v);
const asDigits = (v: string) => {
  let s = v.trim();
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(s)) { const n = Number(s); if (Number.isFinite(n)) s = BigInt(Math.round(n)).toString(); }
  return s.replace(/\.0+$/, "");
};
const STAGE_SYNONYMS: Record<string, string> = { new: "NEW_LEAD", newlead: "NEW_LEAD", fresh: "NEW_LEAD", open: "NEW_LEAD", contacted: "CONTACTED", called: "CONTACTED", interested: "INTERESTED", warm: "INTERESTED",
  qualified: "QUALIFIED", hot: "QUALIFIED", notinterested: "NOT_INTERESTED", notinterest: "NOT_INTERESTED", declined: "NOT_INTERESTED", noteligible: "NOT_ELIGIBLE", ineligible: "NOT_ELIGIBLE",
  invalid: "INVALID_LEAD", invalidlead: "INVALID_LEAD", wrongnumber: "INVALID_LEAD", fake: "INVALID_LEAD" };

export type NormContext = { admissionYear: number };
export type Normalised = { data: Record<string, unknown>; errors: string[]; warnings: string[] };

export function normaliseRow(cells: string[], mapping: Record<string, string>, _ctx?: NormContext): Normalised {
  const errors: string[] = []; const warnings: string[] = [];
  const v: Partial<Record<FieldKey, string>> = {};
  for (const [idx, key] of Object.entries(mapping)) {
    if (!key || !(key in FIELD_BY_KEY)) continue;
    const f = FIELD_BY_KEY[key as FieldKey]; const cell = cells[Number(idx)] ?? "";
    const val = clean(cell, f.max + 40);
    if (val) { v[f.key] = val.slice(0, f.max); if (looksLikeFormula(val)) warnings.push(`${f.label} starts with a formula character; it was kept as plain text`); }
  }
  const data: Record<string, unknown> = {}; const profile: Record<string, string> = {};

  if (/^sample\b/i.test(v.full_name ?? "") && /^sample student/i.test(v.full_name ?? "")) errors.push("This is a sample row from the template. Delete it or replace it with a real student");
  if (!v.full_name) errors.push("Student Name is required");
  else data.full_name = v.full_name;

  if (!v.mobile) errors.push("Mobile Number is required");
  else {
    const m = normaliseIndianMobile(asDigits(v.mobile));
    if (!m) errors.push(`Mobile Number "${v.mobile.slice(0, 20)}" is not a valid 10-digit Indian mobile (starts with 6, 7, 8 or 9)`); else data.mobile = m;
  }
  if (v.alternate_mobile) { const m = normaliseIndianMobile(asDigits(v.alternate_mobile)); if (m) { if (m !== data.mobile) data.alternate_mobile = m; } else warnings.push("Alternate Mobile is not valid and was ignored"); }
  if (v.whatsapp) { const m = normaliseIndianMobile(asDigits(v.whatsapp)); if (m) profile.whatsapp = m; else warnings.push("WhatsApp Number is not valid and was ignored"); }
  if (v.parent_mobile) { const m = normaliseIndianMobile(asDigits(v.parent_mobile)); if (m) profile.parent_mobile = m; else warnings.push("Parent Mobile is not valid and was ignored"); }
  if (v.email) { const e = v.email.toLowerCase(); if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) data.email = e; else warnings.push("Email is not valid and was ignored"); }

  for (const k of ["programme", "stream", "qualification", "state", "district", "campaign_name", "preferred_language"] as const) if (v[k]) data[k] = v[k];
  for (const k of ["city", "institution", "parent_name"] as const) if (v[k]) profile[k] = v[k]!;
  if (v.lead_source) profile.lead_source_label = v.lead_source;
  if (v.passing_year) { const y = Number(asDigits(v.passing_year)); if (Number.isInteger(y) && y >= 1980 && y <= 2100) profile.passing_year = String(y); else warnings.push("Passing Year is not a valid year and was ignored"); }
  if (v.percentage) { const p = Number(asDigits(v.percentage).replace(/%$/, "")); if (Number.isFinite(p) && p >= 0 && p <= 100) profile.percentage = String(Math.round(p * 100) / 100); else warnings.push("Percentage must be between 0 and 100 and was ignored"); }

  if (v.stage) {
    const key = compact(v.stage); const upper = v.stage.trim().toUpperCase().replace(/[\s-]+/g, "_");
    const mapped = (IMPORT_STAGES as readonly string[]).includes(upper) ? upper : STAGE_SYNONYMS[key];
    if (mapped) { if (mapped !== "NEW_LEAD") data.stage = mapped; }
    else if (PROTECTED_STAGES.has(upper) || /counsel|applica|admission|admit|enrol|closed|paid|payment|fee|verified/.test(key)) errors.push(`Lead Status "${v.stage.slice(0, 30)}" cannot be set by import. Applications, counselling, admissions and payments are recorded in the CRM, never imported`);
    else errors.push(`Lead Status "${v.stage.slice(0, 30)}" is not recognised. Use: ${IMPORT_STAGES.map((s) => STAGE_LABELS[s]).join(", ")}`);
  }
  if (v.priority) { const p = v.priority.toUpperCase(); if ((PRIORITIES as readonly string[]).includes(p)) { if (p !== "MEDIUM") data.priority = p; } else warnings.push(`Priority "${v.priority.slice(0, 20)}" is not valid; Medium was used`); }
  if (v.consent) {
    const c = compact(v.consent);
    if (["yes", "y", "true", "given", "granted", "consented", "optin", "optedin", "1", "agreed"].includes(c)) data.consent = true;
    else if (["no", "n", "false", "notgiven", "denied", "declined", "withdrawn", "optout", "0", "unknown"].includes(c)) data.consent = false;
    else warnings.push(`Consent Status "${v.consent.slice(0, 20)}" is not recognised; treated as Not given`);
  }
  if (v.assignee) data.assignee = v.assignee;
  if (v.remarks) data.remarks = v.remarks;
  if (Object.keys(profile).length) data.profile = profile;
  return { data, errors, warnings };
}

export const INSTRUCTION = (e: string) => {
  if (/required/.test(e)) return "Fill in the missing value and re-upload this row.";
  if (/not a valid 10-digit/.test(e)) return "Use a 10-digit Indian mobile, e.g. 9000000001 (+91, spaces and hyphens are fine).";
  if (/sample row/.test(e)) return "Delete the template's sample rows before uploading.";
  if (/cannot be set by import/.test(e)) return "Leave Lead Status blank (New Lead) or use a supported status.";
  if (/not recognised/.test(e)) return "Use one of the supported Lead Status values.";
  return "Correct the value and re-upload this row.";
};
