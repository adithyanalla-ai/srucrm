import { AppShell } from "@/components/layout/AppShell";
import { requireRole } from "@/lib/auth";

export const dynamic = "force-dynamic";
export default async function CounsellorLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireRole("COUNSELLOR");
  return <AppShell profile={profile}>{children}</AppShell>;
}
