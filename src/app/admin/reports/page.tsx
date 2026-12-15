import { Suspense } from "react";
import { ReportsView } from "@/components/views/MoreViews";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><ReportsView /></Suspense>;
}
