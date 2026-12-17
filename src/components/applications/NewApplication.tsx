"use client";
import Link from "next/link";
import { ArrowLeft, Info } from "lucide-react";
import { Card } from "@/components/ui/primitives";
import { ApplicationWizard } from "./ApplicationWizard";

/** A NEW student's online application. Opening this page creates nothing; closing it unsaved leaves no lead and no application. */
export function NewApplication({ role }: { role: "ADMIN" | "COUNSELLOR" }) {
  const base = role === "ADMIN" ? "/admin" : "/counsellor";
  return (
    <div className="space-y-4">
      <Link href={`${base}/applications`} className="inline-flex items-center gap-1 text-xs font-semibold text-app-muted hover:text-brand-orange"><ArrowLeft className="h-3.5 w-3.5" />Applications</Link>
      <Card className="p-4"><h1 className="text-lg font-extrabold">New admission application</h1>
        <p className="mt-1 flex items-start gap-1.5 text-xs text-app-muted"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />Fill in the student&apos;s details. The student is added to the CRM and the application number is issued when you first save the draft — until then nothing is stored, and leaving this page creates no record.</p></Card>
      <ApplicationWizard appId={null} initial={{}} version={1} admin={role === "ADMIN"} role={role} />
    </div>
  );
}
