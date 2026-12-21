import { Suspense } from "react";
import { SocialInbox } from "@/components/social/SocialInbox";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><SocialInbox role="COUNSELLOR" /></Suspense>;
}
