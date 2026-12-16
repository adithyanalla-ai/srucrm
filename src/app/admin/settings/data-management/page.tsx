import { Suspense } from "react";
import { DataManagementView } from "@/components/views/DataManagement";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><DataManagementView /></Suspense>;
}
