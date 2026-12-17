import "server-only";

/** The CRM's public base URL. Trusted configuration first (NEXT_PUBLIC_APP_URL); the request origin is only a fallback. Never a hard-coded deployment domain. */
export function appUrl(requestUrl?: string): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  if (configured && /^https?:\/\//i.test(configured)) return configured;
  if (requestUrl) { try { return new URL(requestUrl).origin; } catch { /* fall through */ } }
  return "";
}
/** The public marketing site that submits enquiries. Display/diagnostics only. */
export const websiteUrl = () => (process.env.WEBSITE_URL?.trim().replace(/\/+$/, "") || "https://sruraipur.vercel.app");
