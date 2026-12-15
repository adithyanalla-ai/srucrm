"use client";
import { createContext, useCallback, useContext, useState } from "react";
import { CheckCircle2, XCircle, Info, X } from "lucide-react";
import { cn } from "@/lib/utils";

type T = { id: number; kind: "success" | "error" | "info"; text: string };
const Ctx = createContext<{ toast: (kind: T["kind"], text: string) => void }>({ toast: () => {} });
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, set] = useState<T[]>([]);
  const toast = useCallback((kind: T["kind"], text: string) => {
    const id = Date.now() + Math.random();
    set((l) => [...l.slice(-3), { id, kind, text }]);
    setTimeout(() => set((l) => l.filter((x) => x.id !== id)), kind === "error" ? 7000 : 3500);
  }, []);
  return (
    <Ctx.Provider value={{ toast }}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} role={t.kind === "error" ? "alert" : "status"} className={cn("pointer-events-auto flex items-start gap-2.5 rounded-lg border bg-white p-3 text-sm shadow-lg animate-fadein",
            t.kind === "success" && "border-green-200", t.kind === "error" && "border-red-200", t.kind === "info" && "border-blue-200")}>
            {t.kind === "success" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-ok" /> : t.kind === "error" ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" /> : <Info className="mt-0.5 h-4 w-4 shrink-0 text-info" />}
            <p className="flex-1 leading-snug">{t.text}</p>
            <button onClick={() => set((l) => l.filter((x) => x.id !== t.id))} className="text-app-muted hover:text-brand-charcoal" aria-label="Dismiss"><X className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
