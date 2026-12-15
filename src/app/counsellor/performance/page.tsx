import { MyPerformanceView } from "@/components/views/CounsellorViews";
import { requireRole } from "@/lib/auth";
export const dynamic = "force-dynamic";
export default async function Page() { const p = await requireRole("COUNSELLOR"); return <MyPerformanceView userId={p.id} />; }
