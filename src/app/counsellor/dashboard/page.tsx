import { Suspense } from "react";
import { DashboardView } from "@/components/dashboard/DashboardView";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><DashboardView role="COUNSELLOR" /></Suspense>;
}
