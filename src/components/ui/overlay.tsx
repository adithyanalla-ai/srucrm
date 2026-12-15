"use client";
import * as Dlg from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export function Dialog({ open, onOpenChange, title, description, children, className }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <Dlg.Root open={open} onOpenChange={onOpenChange}>
      <Dlg.Portal>
        <Dlg.Overlay className="fixed inset-0 z-50 animate-fadein bg-brand-charcoal/40 backdrop-blur-[1px]" />
        <Dlg.Content className={cn("fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-app-border bg-white p-5 shadow-xl animate-fadein", className)}>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div><Dlg.Title className="text-base font-bold">{title}</Dlg.Title>{description ? <Dlg.Description className="mt-1 text-sm text-app-muted">{description}</Dlg.Description> : <Dlg.Description className="sr-only">{title}</Dlg.Description>}</div>
            <Dlg.Close className="rounded-md p-1 text-app-muted hover:bg-slate-100" aria-label="Close"><X className="h-4 w-4" /></Dlg.Close>
          </div>
          {children}
        </Dlg.Content>
      </Dlg.Portal>
    </Dlg.Root>
  );
}

/** Right-hand slide-over (lead drawer). Full-width on phones. */
export function Sheet({ open, onOpenChange, title, children, width = "max-w-2xl" }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; children: React.ReactNode; width?: string }) {
  return (
    <Dlg.Root open={open} onOpenChange={onOpenChange}>
      <Dlg.Portal>
        <Dlg.Overlay className="fixed inset-0 z-40 animate-fadein bg-brand-charcoal/30" />
        <Dlg.Content className={cn("fixed inset-y-0 right-0 z-40 flex w-full animate-slidein flex-col bg-white shadow-2xl sm:border-l sm:border-app-border", width)}>
          <Dlg.Title className="sr-only">{title}</Dlg.Title><Dlg.Description className="sr-only">{title}</Dlg.Description>
          <Dlg.Close className="absolute right-3 top-3 z-10 rounded-md p-1.5 text-app-muted hover:bg-slate-100" aria-label="Close panel"><X className="h-4 w-4" /></Dlg.Close>
          {children}
        </Dlg.Content>
      </Dlg.Portal>
    </Dlg.Root>
  );
}
