import { Suspense } from "react";
import { NotificationsView } from "@/components/views/NotificationsView";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><NotificationsView /></Suspense>;
}
