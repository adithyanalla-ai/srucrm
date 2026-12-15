import { Suspense } from "react";
import { AuditLogsView } from "@/components/views/MoreViews";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><AuditLogsView /></Suspense>;
}
