import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { normaliseIndianMobile } from "@/lib/phone";
import { classifyWebsiteAttribution } from "@/lib/attribution";

export interface WebsiteSubmission {
  submission_id: string; enquiry_type: string; student_name: string; mobile_number: string; email: string; state: string; city_or_district: string;
  qualification: string; interested_program: string; admission_year: string | number; preferred_language: string; consent: boolean; consent_text_version: string;
  consent_text?: string; utm_source: string; utm_medium: string; utm_campaign: string; utm_content: string; utm_term: string; page_url: string; referrer: string; submission_timestamp?: string;
}

/** Map the landing page payload to the shared ingestion contract. Channel stays WEBSITE; paid Meta clicks are attributed to Meta. */
export function websiteToIngest(w: WebsiteSubmission) {
  const attr = classifyWebsiteAttribution(w);
  const received = w.submission_timestamp && !Number.isNaN(Date.parse(w.submission_timestamp)) ? new Date(w.submission_timestamp).toISOString() : undefined;
  return {
    channel: "WEBSITE", acquisition_source: attr.acquisition_source, platform: attr.platform ?? "", external_id: w.submission_id, enquiry_type: w.enquiry_type,
    full_name: w.student_name, mobile: normaliseIndianMobile(w.mobile_number) ?? "", email: w.email, state: w.state, district: w.city_or_district,
    qualification: w.qualification, programme: w.interested_program, admission_year: Number(w.admission_year) || 2027, preferred_language: w.preferred_language,
    campaign_name: w.utm_campaign, utm_source: w.utm_source, utm_medium: w.utm_medium, utm_campaign: w.utm_campaign, utm_content: w.utm_content, utm_term: w.utm_term,
    referrer: w.referrer, page_url: w.page_url, consent: w.consent, consent_text: w.consent_text ?? "", consent_version: w.consent_text_version, received_at: received,
  };
}

export async function ingestLead(payload: Record<string, unknown>) {
  // Website source detail ("SRU Admissions Website") is applied inside crm_ingest_lead itself (migration 0021): the service role has no UPDATE on leads by design.
  const { data, error } = await supabaseAdmin().rpc("crm_ingest_lead", { p: payload });
  if (error) throw new Error(error.message);
  return data as { lead_id: string; is_new: boolean; duplicate_event?: boolean; matched?: boolean; match_reason?: string; enquiry_id?: string };
}
