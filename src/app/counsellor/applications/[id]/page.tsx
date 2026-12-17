import { Suspense } from "react";
import { ApplicationDetail } from "@/components/applications/ApplicationDetail";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><ApplicationDetail id={id} role="COUNSELLOR" /></Suspense>;
}
