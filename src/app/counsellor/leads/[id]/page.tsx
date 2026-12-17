import { Suspense } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { LeadDetail } from "@/components/leads/LeadDetail";

export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <div className="space-y-3">
      <Link href="/counsellor/leads" className="inline-flex items-center gap-1 text-sm font-semibold text-app-muted hover:text-brand-accent"><ArrowLeft className="h-4 w-4" />Back to leads</Link>
      <div className="min-h-[70vh] overflow-hidden rounded-xl border border-app-border bg-white shadow-card lg:h-[calc(100vh-9rem)]">
        <Suspense fallback={<div className="m-5 h-40 animate-pulse rounded-xl bg-slate-100" />}><LeadDetail id={id} role="COUNSELLOR" /></Suspense>
      </div>
    </div>
  );
}
