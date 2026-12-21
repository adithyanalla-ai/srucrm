import { cn } from "@/lib/utils";

/**
 * The student's permanent Lead ID (`leads.lead_code`, generated once by the database, e.g. SRU27-000123). One look everywhere in the CRM so
 * administrators and counsellors always read the same reference. The application number is a separate identifier and is never shown in its place.
 */
export function LeadId({ code, className }: { code?: string | null; className?: string }) {
  if (!code) return null;
  return <span data-testid="lead-id" aria-label={`Lead ID ${code}`} className={cn("inline-block whitespace-nowrap rounded bg-slate-100 px-1.5 py-0.5 align-middle font-mono text-[11px] font-semibold text-app-muted", className)}>{code}</span>;
}
