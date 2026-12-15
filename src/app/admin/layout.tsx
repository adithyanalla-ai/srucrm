import { AppShell } from "@/components/layout/AppShell";
import { requireRole } from "@/lib/auth";

export const dynamic = "force-dynamic";
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const profile = await requireRole("ADMIN");        // server-side gate: counsellors are redirected away from every /admin route
  return <AppShell profile={profile}>{children}</AppShell>;
}
