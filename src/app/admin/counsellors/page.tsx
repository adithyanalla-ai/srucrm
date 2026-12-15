import { Suspense } from "react";
import { CounsellorsView } from "@/components/views/AdminViews";

export default function Page() {
  return <Suspense fallback={<div className="h-40 animate-pulse rounded-xl bg-slate-100" />}><CounsellorsView /></Suspense>;
}
