import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { TIMEZONE } from "./constants";

export const cn = (...i: ClassValue[]) => twMerge(clsx(i));

const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: TIMEZONE, ...o });
const F = {
  dt: fmt({ day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true }),
  dtY: fmt({ day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }),
  d: fmt({ day: "2-digit", month: "short", year: "numeric" }),
  t: fmt({ hour: "numeric", minute: "2-digit", hour12: true }),
  ymd: new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }),
};
export const fmtDateTime = (v?: string | Date | null) => (v ? F.dt.format(new Date(v)) : "—");
export const fmtDateTimeY = (v?: string | Date | null) => (v ? F.dtY.format(new Date(v)) : "—");
export const fmtDate = (v?: string | Date | null) => (v ? F.d.format(new Date(v)) : "—");
export const fmtTime = (v?: string | Date | null) => (v ? F.t.format(new Date(v)) : "—");
/** YYYY-MM-DD in IST */
export const istYmd = (v: string | Date = new Date()) => F.ymd.format(new Date(v));

/** IST has no DST, so a fixed +05:30 offset is exact. */
export const istStart = (ymd: string) => new Date(`${ymd}T00:00:00+05:30`);
export const addDaysYmd = (ymd: string, n: number) => istYmd(new Date(istStart(ymd).getTime() + n * 86_400_000 + 12 * 3_600_000));

export function relativeTime(v?: string | Date | null) {
  if (!v) return "—";
  const diff = new Date(v).getTime() - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  const h = Math.round(abs / 3_600_000);
  const d = Math.round(abs / 86_400_000);
  const txt = m < 1 ? "now" : m < 60 ? `${m}m` : h < 24 ? `${h}h` : `${d}d`;
  if (txt === "now") return "just now";
  return diff < 0 ? `${txt} ago` : `in ${txt}`;
}

export const formatPhone = (p?: string | null) => (p ? p.replace(/^\+91(\d{5})(\d{5})$/, "+91 $1 $2") : "—");
export const telHref = (p: string) => `tel:${p}`;
export const waHref = (p: string, text?: string) => `https://wa.me/${p.replace(/\D/g, "")}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
export const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]?.toUpperCase()).join("");
export const num = (n?: number | null) => (n == null ? "—" : new Intl.NumberFormat("en-IN").format(n));
export const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "—");
export const money = (n?: number | null) => (n == null ? "Not Available" : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(n));
export function duration(sec?: number | null) {
  if (sec == null) return "—";
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${Math.round(sec / 360) / 10} h`;
  return `${Math.round(sec / 8640) / 10} d`;
}
export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** Assignment-target utilisation in percent. May exceed 100 (a target is informational, never a limit); null when no target is set. */
export const targetUtilisation = (assigned: number, target: number): number | null => (target > 0 ? Math.round((assigned / target) * 1000) / 10 : null);
