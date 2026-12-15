import { Suspense } from "react";
import { InboxView } from "@/components/views/InboxView";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><InboxView role="COUNSELLOR" /></Suspense>;
}
