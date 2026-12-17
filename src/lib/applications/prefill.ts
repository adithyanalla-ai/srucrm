import { OPT, type AppData } from "./template";

/** The lead columns the prefill reads (all already stored by the CRM). */
export interface PrefillLead { full_name: string | null; mobile: string | null; alternate_mobile: string | null; email: string | null; state: string | null; district: string | null; programme: string | null; qualification: string | null; stream: string | null; preferred_language: string | null; acquisition_source?: string | null }

const tenDigits = (s: string | null | undefined) => { const d = String(s ?? "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
const norm = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function mapQualification(q: string | null | undefined): string | undefined {
  const s = norm(q); if (!s) return undefined;
  if (/\b(10|x|tenth|ssc|matric)\b/.test(s) || s.includes("10th")) return "CLASS10";
  if (/\b(12|xii|twelfth|intermediate|hsc|plus two|puc)\b/.test(s) || s.includes("12th")) return "CLASS12";
  if (/\biti\b/.test(s)) return "ITI";
  if (/diploma/.test(s)) return "DIPLOMA";
  if (/(post ?graduate|master|m tech|mca|mba|m sc|m com|m a\b|pg)/.test(s)) return "PG_DEGREE";
  if (/(graduate|bachelor|b tech|bca|b sc|b com|b a\b|b pharm|ug\b|degree)/.test(s)) return "UG_DEGREE";
  return undefined;
}
export function mapStream(q: string | null | undefined): string | undefined {
  const s = norm(q); if (!s) return undefined;
  if (/\bpcm\b|maths|mathematics/.test(s)) return "SCI_PCM"; if (/\bpcb\b|biology/.test(s)) return "SCI_PCB";
  if (/commerce/.test(s)) return "COMMERCE"; if (/(arts|humanities)/.test(s)) return "ARTS_HUM"; if (/vocational/.test(s)) return "VOCATIONAL";
  return undefined;
}
export function mapLanguage(q: string | null | undefined): string | undefined {
  const s = norm(q); return OPT.preferred_language.find((o) => norm(o.l) === s || norm(o.v) === s)?.v;
}
const SOURCE_MAP: Record<string, string> = { INSTAGRAM: "instagram", FACEBOOK: "facebook", GOOGLE: "google", WEBSITE: "website", WHATSAPP: "whatsapp", EDUCATIONAL_EXPO: "expo", SCHOOL_VISIT: "school_visit", REFERRAL: "student_referral" };

/**
 * Pre-fills ONLY facts already stored on the lead. Declarations, signatures, consents and every administrative field are deliberately never pre-filled.
 * Empty results are omitted so nothing is overwritten with blanks.
 */
export function prefillFromLead(l: PrefillLead): AppData {
  const d: AppData = {};
  if (l.full_name) d.full_name = l.full_name;
  const mobile = tenDigits(l.mobile); if (mobile) d.mobile = mobile;
  const alt = tenDigits(l.alternate_mobile); if (alt && alt !== mobile) d.alternate_mobile = alt;
  if (l.email) d.email = l.email;
  if (l.programme && !/not sure/i.test(l.programme)) d.programme_applied = l.programme;
  if (l.state) d.state = l.state; if (l.district) d.district = l.district;
  const hq = mapQualification(l.qualification); if (hq) d.highest_qualification = hq;
  const st = mapStream(l.stream) ?? mapStream(l.qualification); if (st) d.academic_stream = st;
  const lang = mapLanguage(l.preferred_language); if (lang) d.preferred_language = lang;
  const src = l.acquisition_source ? SOURCE_MAP[String(l.acquisition_source).toUpperCase()] : undefined; if (src) d.source_of_enquiry = [src];
  return d;
}
