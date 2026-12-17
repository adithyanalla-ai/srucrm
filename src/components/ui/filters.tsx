"use client";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Shared responsive filter layout. Controls wrap by CONTAINER width (auto-fit grid), never by viewport breakpoints, so the same toolbar
 * is correct inside a wide page, a narrow drawer, a tablet and a phone. Every control keeps a minimum readable width (so "Test + production"
 * is never truncated) and `min-w-0` lets native date inputs shrink instead of pushing past their container.
 */
export const FILTER_GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,10.5rem),1fr))] gap-2.5";

export function FilterGrid({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn(FILTER_GRID, className)} {...p} />;
}

/** A visible, associated label above its control. The control receives the generated id when it has none. */
export function FilterField({ label, children, className }: { label: string; children: React.ReactElement<{ id?: string }>; className?: string }) {
  const auto = React.useId();
  const id = children.props.id ?? auto;
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={id} className="mb-1 block truncate text-[11px] font-semibold uppercase tracking-wide text-app-muted">{label}</label>
      {React.cloneElement(children, { id })}
    </div>
  );
}
