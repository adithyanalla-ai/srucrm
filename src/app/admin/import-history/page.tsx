import { Suspense } from "react";
import { ImportHistoryView } from "@/components/import/ImportHistory";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><ImportHistoryView /></Suspense>;
}
