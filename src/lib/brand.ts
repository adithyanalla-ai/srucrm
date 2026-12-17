/**
 * Brand configuration — ONE place for the product identity and (separately) for the university workspace.
 *
 * PRODUCT   = who makes the CRM (Eject Solutions). Drives the whole application chrome: sidebar, login, titles, favicon, colours, typography.
 * UNIVERSITY = who is using it today (Shri Rawatpura Sarkar University). Used only where university context is needed; generated admission PDFs
 *              and the admission form keep their own university branding (see src/lib/applications) and do not read from PRODUCT.
 * A future university-specific theme changes UNIVERSITY only; no interface redesign is needed. (No multi-tenancy is implied here.)
 */
export const PRODUCT = {
  name: "Eject CRM",
  company: "Eject Solutions",
  attribution: "by Eject Solutions",
  tagline: "You Reveal, We Resolve",
  description: "Admissions and lead management CRM by Eject Solutions.",
  logo: { src: "/brand/eject-logo.png", width: 180, height: 87, alt: "Eject Solutions" },       // original artwork, never recoloured or stretched
  favicon: "/brand/eject-favicon.png",
  colors: { yellow: "#FFC914", charcoal: "#171717", ivory: "#FAF9F6", cream: "#FFF5D6", white: "#FFFFFF" },
  font: "Poppins",
} as const;

export const UNIVERSITY = {
  name: "Shri Rawatpura Sarkar University",
  short: "SRU",
  location: "Raipur, Chhattisgarh",
  session: "Admissions 2027–28",
  logo: { src: "/brand/sru-logo.webp", width: 64, height: 64, alt: "Shri Rawatpura Sarkar University" },
  colors: { orange: "#F58220", red: "#C92026", gold: "#FFB52E", ivory: "#FFFBF5", charcoal: "#171D2B" },
  font: "Montserrat",
} as const;

/** Browser tab title helpers. */
export const pageTitle = (page?: string) => (page ? `${page} · ${PRODUCT.name}` : PRODUCT.name);
