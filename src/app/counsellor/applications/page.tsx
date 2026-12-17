import { Suspense } from "react";
import { ApplicationsManager } from "@/components/applications/ApplicationsManager";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><ApplicationsManager role="COUNSELLOR" /></Suspense>;
}
