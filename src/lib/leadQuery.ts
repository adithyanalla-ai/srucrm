import { addDaysYmd, istStart, istYmd } from "./utils";

export interface LeadFilters {
  q?: string; stage?: string; source?: string; platform?: string; programme?: string; state?: string; district?: string; counsellor?: string; campaign?: string;
  followUp?: "due_today" | "overdue" | "scheduled" | "none"; milestone?: string; from?: string; to?: string; view?: string; review?: string;
  sort?: string; dir?: "asc" | "desc"; page?: number; size?: number;
}
export const FILTER_KEYS: (keyof LeadFilters)[] = ["q","stage","source","platform","programme","state","district","counsellor","campaign","followUp","milestone","from","to","view","review"];

/** Saved views (spec §13). Each view is just a filter preset, so admins can also save their own. */
export const SYSTEM_VIEWS: { key: string; label: string; filters: Partial<LeadFilters> }[] = [
  { key: "all", label: "All Leads", filters: {} },
  { key: "new-today", label: "New Today", filters: { view: "new-today" } },
  { key: "unassigned", label: "Unassigned", filters: { counsellor: "unassigned" } },
  { key: "not-contacted", label: "Not Contacted", filters: { view: "not-contacted" } },
  { key: "interested", label: "Interested", filters: { stage: "INTERESTED" } },
  { key: "follow-up-due", label: "Follow-up Due", filters: { followUp: "due_today" } },
  { key: "overdue", label: "Overdue", filters: { followUp: "overdue" } },
  { key: "application-pending", label: "Application Pending", filters: { view: "application-pending" } },
  { key: "admission-confirmed", label: "Admission Confirmed", filters: { stage: "ADMISSION_CONFIRMED" } },
];
const OPEN_STAGES_NEW = ["NEW_LEAD"];

const ms = {
  contacted: "first_contacted_at", interested: "first_interested_at", qualified: "first_qualified_at", applications: "application_submitted_at", confirmed: "admission_confirmed_at",
} as const;

/** Apply filters to a PostgREST query builder. Everything runs in the database (server-side filtering, sorting and pagination). */
export function applyLeadFilters<Q extends { [k: string]: any }>(query: Q, f: LeadFilters): Q {
  let q: any = query;
  const today = istYmd(); const start = istStart(today).toISOString(); const end = istStart(addDaysYmd(today, 1)).toISOString();
  const term = f.q?.replace(/[%,()]/g, " ").trim();
  if (term) { const digits = term.replace(/\D/g, ""); q = q.or(`full_name.ilike.%${term}%,lead_code.ilike.%${term}%${digits.length >= 3 ? `,mobile.ilike.%${digits}%` : ""}`); }
  if (f.stage) q = q.eq("stage", f.stage);
  if (f.source) q = q.eq("acquisition_source", f.source);
  if (f.platform) q = q.eq("acquisition_platform", f.platform);
  if (f.programme) q = q.eq("programme", f.programme);
  if (f.state) q = q.eq("state", f.state);
  if (f.district) q = q.ilike("district", f.district);
  if (f.campaign) q = q.eq("campaign_name", f.campaign);
  if (f.counsellor === "unassigned") q = q.is("assigned_to", null);
  else if (f.counsellor === "assigned") q = q.not("assigned_to", "is", null);
  else if (f.counsellor) q = q.eq("assigned_to", f.counsellor);
  if (f.from) q = q.gte("created_at", f.from);
  if (f.to) q = q.lt("created_at", f.to);
  if (f.followUp === "overdue") q = q.lt("next_follow_up_at", new Date().toISOString());
  else if (f.followUp === "due_today") q = q.gte("next_follow_up_at", start).lt("next_follow_up_at", end);
  else if (f.followUp === "scheduled") q = q.not("next_follow_up_at", "is", null);
  else if (f.followUp === "none") q = q.is("next_follow_up_at", null);
  if (f.review === "1") q = q.eq("needs_review", true);
  if (f.milestone) {
    if (f.milestone === "unassigned") q = q.is("assigned_to", null).not("stage", "in", "(INVALID_LEAD,CLOSED,NOT_INTERESTED,NOT_ELIGIBLE)");
    else if (f.milestone === "assigned") q = q.not("assigned_to", "is", null);
    else if (f.milestone === "closed") q = q.in("stage", ["NOT_INTERESTED", "NOT_ELIGIBLE", "INVALID_LEAD", "CLOSED"]);
    else if (f.milestone in ms) q = q.not(ms[f.milestone as keyof typeof ms], "is", null);
  }
  switch (f.view) {
    case "new": q = q.in("stage", OPEN_STAGES_NEW); break;
    case "assigned": q = q.not("assigned_to", "is", null); break;
    case "new-today": q = q.gte("created_at", start); break;
    case "not-contacted": q = q.is("first_contacted_at", null).not("stage", "in", "(INVALID_LEAD,CLOSED,NOT_INTERESTED,NOT_ELIGIBLE)"); break;
    case "application-pending": q = q.in("stage", ["APPLICATION_STARTED", "ADMISSION_PROCESSING"]).or("application_status.neq.SUBMITTED,stage.eq.ADMISSION_PROCESSING"); break;
  }
  return q as Q;
}

export function filtersFromParams(sp: URLSearchParams): LeadFilters {
  const f: LeadFilters = {};
  for (const k of FILTER_KEYS) { const v = sp.get(k); if (v) (f as any)[k] = v; }
  f.sort = sp.get("sort") || "created_at"; f.dir = sp.get("dir") === "asc" ? "asc" : "desc";
  f.page = Math.max(0, Number(sp.get("page") || 0) || 0); f.size = [25, 50, 100].includes(Number(sp.get("size"))) ? Number(sp.get("size")) : 25;
  return f;
}
export function paramsFromFilters(f: LeadFilters): URLSearchParams {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) { const v = (f as any)[k]; if (v) p.set(k, String(v)); }
  if (f.sort && f.sort !== "created_at") p.set("sort", f.sort); if (f.dir === "asc") p.set("dir", "asc");
  if (f.page) p.set("page", String(f.page)); if (f.size && f.size !== 25) p.set("size", String(f.size));
  return p;
}
export const SORTABLE: Record<string, string> = { lead_code: "lead_code", full_name: "full_name", programme: "programme", state: "state", acquisition_source: "acquisition_source", campaign_name: "campaign_name", stage: "stage", last_contacted_at: "last_contacted_at", next_follow_up_at: "next_follow_up_at", created_at: "created_at", priority: "priority" };
