"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * Width of an element's OWN box (not the viewport). The sidebar, zoom level and browser window all change how much room a workspace
 * really has, so layouts that must never collapse (the Social Inbox) choose their arrangement from this, not from viewport breakpoints.
 */
export function useContainerWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null); const [width, setWidth] = useState(0);
  const ref = useCallback((n: T | null) => setEl(n), []);
  useEffect(() => {
    if (!el) return; setWidth(Math.round(el.getBoundingClientRect().width));
    const ro = new ResizeObserver((entries) => { const w = Math.round(entries[0].contentRect.width); setWidth((p) => (Math.abs(p - w) >= 1 ? w : p)); });
    ro.observe(el); return () => ro.disconnect();
  }, [el]);
  return [ref, width];
}
/** Arrangement of the inbox for a given workspace width (CSS px, after the sidebar). Thread never gets less than ~420px. */
export type InboxMode = "wide" | "medium" | "narrow";
export const inboxMode = (w: number): InboxMode => (w >= 1120 ? "wide" : w >= 700 ? "medium" : "narrow");
