import { Suspense } from "react";
import { CallsView } from "@/components/views/CallsView";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><CallsView role="ADMIN" /></Suspense>;
}
