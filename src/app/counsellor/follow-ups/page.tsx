import { Suspense } from "react";
import { FollowUpsView } from "@/components/views/FollowUpsView";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><FollowUpsView role="COUNSELLOR" /></Suspense>;
}
