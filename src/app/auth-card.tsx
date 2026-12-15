import Image from "next/image";

export function AuthCard({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-gradient-to-br from-brand-ivory via-white to-orange-50 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <Image src="/brand/sru-logo.webp" alt="Shri Rawatpura Sarkar University" width={72} height={72} className="mb-3 h-[72px] w-[72px] rounded-full shadow-card" priority />
          <p className="text-sm font-extrabold text-brand-charcoal">SRU Admissions CRM</p>
          <p className="text-xs font-semibold text-brand-red">Admissions 2027 · Internal use only</p>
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
