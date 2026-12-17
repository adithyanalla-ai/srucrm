"use client";
import { cn } from "@/lib/utils";

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { value: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn("scroll-thin flex gap-1 overflow-x-auto border-b border-app-border", className)}>
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} onClick={() => onChange(t.value)}
          className={cn("relative -mb-px whitespace-nowrap border-b-2 px-3 py-2 text-xs font-semibold transition", value === t.value ? "border-brand-yellow text-brand-charcoal" : "border-transparent text-app-muted hover:text-brand-charcoal")}>
          {t.label}{t.count != null && t.count > 0 && <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px]">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
