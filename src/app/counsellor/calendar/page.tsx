import { Suspense } from "react";
import { CalendarView } from "@/components/views/CalendarView";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><CalendarView role="COUNSELLOR" /></Suspense>;
}
