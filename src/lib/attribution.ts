/**
 * Website enquiries can originate from paid Meta ads. We keep the ENQUIRY CHANNEL as Website and attribute the ACQUISITION
 * SOURCE to Meta only when UTM data says the click was a paid Facebook/Instagram click. Organic bio-link traffic stays Website.
 */
const META_SOURCES = new Set(["facebook", "fb", "instagram", "ig", "meta", "facebook_ads", "instagram_ads", "fb_ads", "ig_ads"]);
const PAID_MEDIUM = /^(cpc|ppc|paid|paid[-_ ]?social|social[-_ ]?paid|paidsocial|ads?|cpm|cpv|display)$/i;

export interface Utm { utm_source?: string | null; utm_medium?: string | null; utm_campaign?: string | null }

export function classifyWebsiteAttribution(u: Utm): { acquisition_source: "META" | "WEBSITE"; platform: "facebook" | "instagram" | null } {
  const src = (u.utm_source ?? "").trim().toLowerCase();
  const med = (u.utm_medium ?? "").trim();
  if (META_SOURCES.has(src) && (PAID_MEDIUM.test(med) || /paid|_ads?$/i.test(med) || /_ads?$/.test(src))) {
    const platform = src.startsWith("i") ? "instagram" : src === "meta" ? null : "facebook";
    return { acquisition_source: "META", platform };
  }
  return { acquisition_source: "WEBSITE", platform: null };
}
