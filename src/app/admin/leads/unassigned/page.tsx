import { Suspense } from "react";
import { AssignmentsView } from "@/components/views/AdminViews";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><AssignmentsView unassignedOnly /></Suspense>;
}
