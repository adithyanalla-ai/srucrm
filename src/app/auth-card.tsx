import Image from "next/image";
import { PRODUCT, UNIVERSITY } from "@/lib/brand";

export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-ivory via-white to-brand-cream px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <Image src={PRODUCT.logo.src} alt={PRODUCT.logo.alt} width={PRODUCT.logo.width} height={PRODUCT.logo.height} className="mb-3 h-auto w-[120px]" priority />
          <p className="text-base font-extrabold text-brand-charcoal">{PRODUCT.name}</p>
          <p className="text-[11px] font-medium text-app-muted">{PRODUCT.attribution}</p>
          <div className="font-uni mt-4 flex items-center gap-2 rounded-lg border border-app-border bg-white px-3 py-1.5 text-left">
            <Image src={UNIVERSITY.logo.src} alt="" width={28} height={28} className="h-7 w-7 rounded-full" />
            <div className="leading-tight"><p className="text-[11px] font-bold text-brand-charcoal">{UNIVERSITY.name}</p><p className="text-[10px] font-medium text-app-muted">{UNIVERSITY.session} · Internal use only</p></div>
          </div>
        </div>
        <div className="rounded-2xl border border-app-border bg-white p-6 shadow-card">
          <h1 className="text-lg font-bold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-app-muted">{subtitle}</p>}
          <div className="mt-5">{children}</div>
        </div>
        <p className="mt-4 text-center text-[11px] text-app-muted">Access is by invitation from an administrator. Student data is confidential.</p>
      </div>
    </main>
  );
}
