"use client";
import { useRouter } from "next/navigation";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

/**
 * In-app navigation for cards, sidebar items and "view all" actions. It renders `role="link"` (not an anchor), so the browser never shows a raw URL
 * in its status bar / tooltip over dashboard cards, while navigation stays fully accessible:
 *   • focusable (Tab), activated with Enter, announced as a link, `aria-current` supported;
 *   • Ctrl/Cmd/Shift-click and middle-click open the page in a new tab;
 *   • the destination is prefetched on hover / focus.
 */
export function ActionLink({ href, children, className, onClick, ...rest }: {
  href: string; children: ReactNode; className?: string; onClick?: () => void;
  "aria-current"?: "page" | undefined; "aria-label"?: string; title?: string; "data-testid"?: string;
}) {
  const router = useRouter();
  const newTab = () => window.open(href, "_blank", "noopener,noreferrer");
  const go = (e: MouseEvent | KeyboardEvent) => { onClick?.(); if (e.metaKey || e.ctrlKey || e.shiftKey) newTab(); else router.push(href); };
  return (
    <span role="link" tabIndex={0} className={className} {...rest}
      onClick={(e) => go(e)}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); newTab(); } }}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(e); } }}
      onMouseEnter={() => router.prefetch(href)} onFocus={() => router.prefetch(href)}>
      {children}
    </span>
  );
}
