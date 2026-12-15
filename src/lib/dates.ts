import { addDaysYmd, istStart, istYmd } from "./utils";
import { CAMPAIGN_START } from "./constants";

export type RangeKey = "today" | "yesterday" | "7d" | "30d" | "month" | "custom" | "campaign";
export const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: "today", label: "Today" }, { value: "yesterday", label: "Yesterday" }, { value: "7d", label: "Last 7 Days" },
  { value: "30d", label: "Last 30 Days" }, { value: "month", label: "This Month" }, { value: "custom", label: "Custom Date Range" },
  { value: "campaign", label: "Admissions 2027" },
];

/** [from, to) in ISO strings, computed on IST day boundaries. */
export function resolveRange(key: RangeKey, custom?: { from?: string; to?: string }): { from: string; to: string; label: string } {
  const today = istYmd();
  const tomorrow = addDaysYmd(today, 1);
  let f = today, t = tomorrow;
  switch (key) {
    case "yesterday": f = addDaysYmd(today, -1); t = today; break;
    case "7d": f = addDaysYmd(today, -6); break;
    case "30d": f = addDaysYmd(today, -29); break;
    case "month": f = `${today.slice(0, 8)}01`; break;
    case "campaign": f = CAMPAIGN_START; t = "2100-01-01"; break;
    case "custom": f = custom?.from || today; t = addDaysYmd(custom?.to || today, 1); break;
  }
  return { from: istStart(f).toISOString(), to: istStart(t).toISOString(), label: RANGE_OPTIONS.find((r) => r.value === key)?.label ?? "" };
}
export const ALL_TIME = { from: "2000-01-01T00:00:00Z", to: "2100-01-01T00:00:00Z" };
