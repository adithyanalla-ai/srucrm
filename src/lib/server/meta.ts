import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { normaliseIndianMobile } from "@/lib/phone";
import { ingestLead } from "./ingest";
import { integrationNotice } from "./webhooks";

export const GRAPH = () => `https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION || "v21.0"}`;
export const metaConfigured = () => Boolean(process.env.META_APP_SECRET && process.env.META_VERIFY_TOKEN);
export const metaCanFetch = () => Boolean(process.env.META_PAGE_ACCESS_TOKEN);

export interface MetaLead {
  id: string; created_time?: string; ad_id?: string; ad_name?: string; adset_id?: string; adset_name?: string; campaign_id?: string; campaign_name?: string;
  form_id?: string; platform?: string; is_organic?: boolean; field_data?: { name: string; values: string[] }[];
}

const FIELD_ALIASES: Record<string, string[]> = {
  full_name: ["full_name", "name", "student_name", "student_full_name", "your_name"],
  first_name: ["first_name"], last_name: ["last_name"],
  mobile: ["phone_number", "phone", "mobile", "mobile_number", "contact_number", "whatsapp_number", "whatsapp"],
  email: ["email", "email_address", "work_email"],
  district: ["city", "district", "city_or_district", "location", "town"],
  state: ["state", "province", "state_name"],
  qualification: ["qualification", "education", "current_qualification", "highest_qualification", "class", "current_class"],
  stream: ["stream", "subject_stream"],
  programme: ["programme", "program", "course", "interested_course", "interested_programme", "interested_program", "course_interested", "which_course_are_you_interested_in?", "which_course_are_you_interested_in"],
  preferred_language: ["preferred_language", "language", "preferred_call_language"],
};
export const CRM_FIELDS = Object.keys(FIELD_ALIASES).filter((k) => !["first_name", "last_name"].includes(k));

/** Normalise Instant-Form answers to CRM fields. Admin-configured mappings (form question key → CRM field) win over built-in aliases. */
export function mapMetaFields(fieldData: MetaLead["field_data"], custom: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const norm = (s: string) => s.toLowerCase().trim().replace(/[\s-]+/g, "_");
  const first = (v?: string[]) => (v?.find((x) => x && x.trim()) ?? "").trim();
  const customN = Object.fromEntries(Object.entries(custom).map(([k, v]) => [norm(k), v]));
  const reverse = new Map<string, string>();
  for (const [crm, aliases] of Object.entries(FIELD_ALIASES)) for (const a of aliases) reverse.set(a, crm);
  for (const f of fieldData ?? []) {
    const key = norm(f.name); const val = first(f.values); if (!val) continue;
    const target = customN[key] ?? reverse.get(key);
    if (target) out[target] ??= val;
  }
  const full = out.full_name || [out.first_name, out.last_name].filter(Boolean).join(" ");
  delete out.first_name; delete out.last_name;
  const mobile = normaliseIndianMobile(out.mobile?.replace(/^p:/i, "")) ?? "";   // Meta prefixes numbers with "p:"
  return { ...out, full_name: full, mobile };
}

export function metaPlatform(p?: string): "facebook" | "instagram" | null {
  const s = (p ?? "").toLowerCase();
  if (s === "ig" || s.includes("insta")) return "instagram";
  if (s === "fb" || s.includes("face")) return "facebook";
  return null;                                         // never guess when Meta does not say
}

export async function fetchLead(leadgenId: string): Promise<MetaLead> {
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  if (!token) throw Object.assign(new Error("META_PAGE_ACCESS_TOKEN is not configured"), { permission: true });
  const url = `${GRAPH()}/${encodeURIComponent(leadgenId)}?fields=created_time,id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,field_data,is_organic,platform&access_token=${encodeURIComponent(token)}`;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 12_000);
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: "no-store" });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = j?.error?.code; const msg = j?.error?.message ?? `HTTP ${res.status}`;
      throw Object.assign(new Error(`Meta Graph API: ${msg}`), { permission: code === 190 || code === 10 || code === 200 || res.status === 403 });
    }
    return j as MetaLead;
  } finally { clearTimeout(t); }
}

/** Fetch → normalise → dedupe/persist. Throws on failure so the event is kept FAILED and retried. */
export async function processMetaLead(ev: { leadgen_id: string; page_id?: string; form_id?: string; ad_id?: string; created_time?: number | string }) {
  const db = supabaseAdmin();
  let lead: MetaLead;
  try { lead = await fetchLead(ev.leadgen_id); }
  catch (e) {
    if ((e as any).permission) await integrationNotice("META_LEADS", "PERMISSION_REQUIRED", (e as Error).message);
    throw e;
  }
  const { data: cfg } = await db.from("integration_settings").select("config").eq("provider", "META_LEADS").single();
  const custom = ((cfg?.config as any)?.field_mappings ?? {}) as Record<string, string>;
  const m = mapMetaFields(lead.field_data, custom);
  const created = lead.created_time ?? (typeof ev.created_time === "number" ? new Date(ev.created_time * 1000).toISOString() : ev.created_time);
  const platform = metaPlatform(lead.platform);
  return ingestLead({
    channel: "META", acquisition_source: "META", platform: platform ?? "", external_id: lead.id, enquiry_type: "meta_instant_form",
    full_name: m.full_name, mobile: m.mobile, email: m.email ?? "", state: m.state ?? "", district: m.district ?? "", qualification: m.qualification ?? "", stream: m.stream ?? "",
    programme: m.programme ?? "", preferred_language: m.preferred_language ?? "", admission_year: 2027, consent: true,
    consent_text: "Submitted a Meta Instant Form (consent captured on the form)", consent_version: "meta-instant-form",
    campaign_id: lead.campaign_id ?? "", campaign_name: lead.campaign_name ?? "", adset_id: lead.adset_id ?? "", adset_name: lead.adset_name ?? "",
    ad_id: lead.ad_id ?? ev.ad_id ?? "", ad_name: lead.ad_name ?? "", form_id: lead.form_id ?? ev.form_id ?? "", page_id: ev.page_id ?? "", received_at: created,
  });
}
