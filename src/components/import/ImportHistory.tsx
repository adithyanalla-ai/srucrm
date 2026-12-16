"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Download, Upload } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { unwrap } from "@/hooks/useData";
import { Card, EmptyState, PageHeader, Skeleton } from "@/components/ui/primitives";
import { fmtDateTimeY } from "@/lib/utils";

type B = { id: string; batch_code: string; file_name: string; created_at: string; campaign_name: string | null; source_category: string; total_rows: number; created_count: number; repeat_count: number;
  review_count: number; invalid_rows: number; skipped_count: number; failed_count: number; status: string; is_test: boolean; test_cleaned_at: string | null; cleanup_status?: string; cleaned_at?: string | null; cleanup_summary?: { leads_deleted?: number; protected?: number; leads_remaining?: number } | null; cleaner?: { full_name: string } | null; uploader: { full_name: string } | null };
const TONE: Record<string, string> = { COMPLETED: "bg-green-50 text-success", COMPLETED_WITH_ERRORS: "bg-amber-50 text-warn", PROCESSING: "bg-blue-50 text-blue-700", VALIDATED: "bg-slate-100 text-slate-700", UPLOADED: "bg-slate-100 text-slate-700", FAILED: "bg-red-50 text-danger" };
const LABEL: Record<string, string> = { COMPLETED: "Completed", COMPLETED_WITH_ERRORS: "Completed with errors", PROCESSING: "In progress", VALIDATED: "Ready to import", UPLOADED: "Not validated", FAILED: "Failed" };

export function ImportHistoryView() {
  const q = useQuery({
    queryKey: ["import-batches"], refetchInterval: 15_000,
    queryFn: async () => unwrap(await supabaseBrowser().from("import_batches").select("id, batch_code, file_name, created_at, campaign_name, source_category, total_rows, created_count, repeat_count, review_count, invalid_rows, skipped_count, failed_count, status, is_test, test_cleaned_at, cleanup_status, cleaned_at, cleanup_summary, cleaner:user_profiles!cleaned_by(full_name), uploader:user_profiles!uploaded_by(full_name)").order("created_at", { ascending: false }).limit(100)) as unknown as B[],
  });
  const link = "inline-flex items-center gap-1 text-xs font-semibold text-brand-orange hover:underline";
  return (
    <div className="space-y-4">
      <PageHeader title="Import History" description="Every bulk import, who ran it and what happened. Imports can be resumed or have their failed rows retried; nothing is ever deleted or rolled back from here." actions={<Link href="/admin/import-export" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-brand-gradient px-3.5 text-sm font-semibold text-white"><Upload className="h-4 w-4" />Import leads</Link>} />
      {q.isLoading ? <Skeleton className="h-64" /> : !q.data?.length ? <EmptyState title="No imports yet" description="Imported files appear here with their results." /> : (
        <Card className="overflow-x-auto p-0"><table className="w-full min-w-[60rem] text-sm"><thead className="bg-slate-50 text-left text-xs uppercase text-app-muted"><tr>
          {["Batch", "File", "Uploaded by", "Date", "Campaign / source", "Rows", "New", "Repeat", "Dup. review", "Invalid", "Failed", "Status", ""].map((h) => <th key={h} className="p-2.5">{h}</th>)}</tr></thead>
          <tbody>{q.data.map((b) => <tr key={b.id} className="border-t border-app-border align-top">
            <td className="p-2.5 font-semibold">{b.batch_code}</td><td className="max-w-[12rem] truncate p-2.5" title={b.file_name}>{b.file_name}</td><td className="p-2.5">{b.uploader?.full_name ?? "—"}</td><td className="p-2.5">{fmtDateTimeY(b.created_at)}</td>
            <td className="p-2.5">{b.campaign_name || "—"}<div className="text-xs text-app-muted">{b.source_category}</div></td>
            <td className="p-2.5 tabular-nums">{b.total_rows}</td><td className="p-2.5 tabular-nums">{b.created_count}</td><td className="p-2.5 tabular-nums">{b.repeat_count}</td><td className="p-2.5 tabular-nums">{b.review_count}</td><td className="p-2.5 tabular-nums">{b.invalid_rows + b.skipped_count}</td><td className="p-2.5 tabular-nums">{b.failed_count}</td>
            <td className="p-2.5"><span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[b.status] ?? ""}`}>{LABEL[b.status] ?? b.status}</span>{b.is_test && <div className="mt-1"><span className="rounded bg-orange-100 px-1.5 py-0.5 text-[10px] font-bold text-brand-orange">{b.test_cleaned_at ? "TEST DATA CLEANED UP" : "TEST DATA"}</span></div>}{b.cleanup_status && b.cleanup_status !== "NONE" && <div className="mt-1 text-[10px] font-semibold text-success">{b.cleanup_status === "CLEANED_UP" ? "Cleaned up" : "Partially cleaned up"}{b.cleaner?.full_name ? ` by ${b.cleaner.full_name}` : ""}{b.cleaned_at ? ` · ${new Date(b.cleaned_at).toLocaleDateString("en-IN")}` : ""} · deleted {b.cleanup_summary?.leads_deleted ?? 0}, protected {b.cleanup_summary?.protected ?? 0}</div>}</td>
            <td className="space-y-1 p-2.5">
              {["VALIDATED", "PROCESSING", "UPLOADED"].includes(b.status) && <div><Link className={link} href={`/admin/import-export?batch=${b.id}`}>Resume</Link></div>}
              {b.status === "COMPLETED_WITH_ERRORS" && <div><Link className={link} href={`/admin/import-export?batch=${b.id}`}>Retry failed</Link></div>}
              <div><a className={link} href={`/api/import/batches/${b.id}/report?kind=report`}><Download className="h-3 w-3" />Report</a></div>
              {b.failed_count > 0 && <div><a className={link} href={`/api/import/batches/${b.id}/report?kind=failed`}><Download className="h-3 w-3" />Failed rows</a></div>}
              {b.invalid_rows > 0 && <div><a className={link} href={`/api/import/batches/${b.id}/report?kind=invalid`}><Download className="h-3 w-3" />Invalid rows</a></div>}
            </td></tr>)}</tbody></table></Card>
      )}
    </div>
  );
}
