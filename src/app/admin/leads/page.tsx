import { Suspense } from "react";
import { LeadsTable } from "@/components/leads/LeadsTable";
import { PageHeader } from "@/components/ui/primitives";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><><PageHeader title="All Leads" description="Every unique student across Meta, website, WhatsApp, imports and manual entry." /><div className="mt-4"><LeadsTable role="ADMIN" /></div></></Suspense>;
}
