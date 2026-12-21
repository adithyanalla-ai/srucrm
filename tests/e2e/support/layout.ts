/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * In-page layout assertions used by the responsive audit. Everything runs inside the browser against the REAL rendered DOM:
 *  - page-level horizontal overflow
 *  - interactive controls clipped by the viewport or by an ancestor that clips
 *  - overlapping siblings in a toolbar / header row
 *  - collapsed (unusably narrow) content panels
 */
export interface Issue { kind: "page-overflow" | "clipped-control" | "overlap" | "collapsed-panel" | "text-overflow"; detail: string }

export async function auditLayout(page: any, opts: { header?: boolean; panels?: string[]; minPanel?: Record<string, number> } = {}): Promise<Issue[]> {
  return page.evaluate((o: { header?: boolean; panels?: string[]; minPanel?: Record<string, number> }) => {
    const issues: { kind: string; detail: string }[] = [];
    const vw = document.documentElement.clientWidth;
    const label = (el: Element) => (el.getAttribute("data-testid") || el.getAttribute("aria-label") || (el as HTMLElement).innerText?.slice(0, 30) || el.tagName).replace(/\s+/g, " ");
    const visible = (el: Element) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
    // an ancestor that scrolls horizontally on purpose (tables etc.) makes its content legitimately wider
    const scrollsX = (el: Element | null) => { for (let p = el?.parentElement; p; p = p.parentElement) { const cs = getComputedStyle(p); if (/(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth) return true; } return false; };
    const clippedByAncestor = (el: Element) => {
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p); if (!/(hidden|clip)/.test(cs.overflowX) && !/(hidden|clip)/.test(cs.overflow)) continue;
        const pr = p.getBoundingClientRect(); if (r.right > pr.right + 2 || r.left < pr.left - 2) return label(p);
      }
      return null;
    };
    if (document.documentElement.scrollWidth > vw + 1) {
      const culprits: string[] = [];   // the DEEPEST elements that stick out, so the report names the real cause
      document.querySelectorAll("body *").forEach((el) => { if (!visible(el) || scrollsX(el)) return; const r = el.getBoundingClientRect(); if (r.right > vw + 1 && !Array.from(el.children).some((c) => c.getBoundingClientRect().right > vw + 1 && visible(c))) culprits.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(" ").slice(0, 4).join(".")}[${Math.round(r.left)}–${Math.round(r.right)}]`); });
      issues.push({ kind: "page-overflow", detail: `scrollWidth ${document.documentElement.scrollWidth} > viewport ${vw}; ${culprits.slice(0, 3).join(" | ")}` });
    }
    const seen = new Set<string>();
    document.querySelectorAll("button, a[href], input, select, textarea, [role=tab], [role=button]").forEach((el) => {
      if (!visible(el) || el.closest("[aria-hidden=true]") || el.closest(".sr-only")) return;
      const r = el.getBoundingClientRect(); if (scrollsX(el)) return;
      const key = label(el); if (seen.has(key)) return;
      if (r.right > vw + 2 || r.left < -2) { seen.add(key); issues.push({ kind: "clipped-control", detail: `${key} spans ${Math.round(r.left)}–${Math.round(r.right)} of ${vw}` }); return; }
      const c = clippedByAncestor(el); if (c) { seen.add(key); issues.push({ kind: "clipped-control", detail: `${key} clipped by ${c}` }); }
    });
    // text that overflows its own box without truncation (not scrollable, not ellipsised)
    document.querySelectorAll("h1,h2,h3,p,span,td,th,label,li,a,button").forEach((el) => {
      const h = el as HTMLElement; if (!visible(h) || h.closest(".sr-only") || h.children.length > 2) return;
      const cs = getComputedStyle(h); if (cs.display === "inline") return;
      if (h.scrollWidth > h.clientWidth + 2 && cs.overflow === "visible" && cs.textOverflow !== "ellipsis" && !scrollsX(h)) {
        const r = h.getBoundingClientRect(); const parent = h.parentElement!.getBoundingClientRect();
        if (r.right > parent.right + 2 || r.right > vw) { const k = "t:" + label(h); if (!seen.has(k)) { seen.add(k); issues.push({ kind: "text-overflow", detail: `${label(h)} overflows its box` }); } }
      }
    });
    if (o.header) {
      const hd = document.querySelector("header"); if (hd) {
        const kids = Array.from(hd.querySelectorAll<HTMLElement>("input, button, select, kbd, [role=status], a")).filter((e) => visible(e) && !e.closest(".sr-only"));
        const box = kids.map((e) => ({ e, r: e.getBoundingClientRect() }));
        for (let i = 0; i < box.length; i++) for (let j = i + 1; j < box.length; j++) {
          const a = box[i], b = box[j]; if (a.e.contains(b.e) || b.e.contains(a.e)) continue;
          if (a.e.tagName === "KBD" && b.e.tagName === "INPUT" || a.e.tagName === "INPUT" && b.e.tagName === "KBD") {   // the shortcut hint sits inside the input: it must not cover the typed text / placeholder
            const input = (a.e.tagName === "INPUT" ? a : b), kbd = (a.e.tagName === "KBD" ? a : b); const pr = parseFloat(getComputedStyle(input.e).paddingRight);
            if (kbd.r.left < input.r.right - pr + 1) issues.push({ kind: "overlap", detail: `shortcut hint overlaps the search text area (padding ${pr}px)` }); continue;
          }
          const ox = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), oy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
          if (ox > 2 && oy > 2) issues.push({ kind: "overlap", detail: `header: “${label(a.e)}” overlaps “${label(b.e)}”` });
        }
        if (hd.getBoundingClientRect().height > 80) issues.push({ kind: "overlap", detail: `header grew to ${Math.round(hd.getBoundingClientRect().height)}px (wrapping)` });
      }
    }
    for (const id of o.panels ?? []) {
      const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null; if (!el || !visible(el)) continue;
      const w = el.getBoundingClientRect().width, min = Math.min(o.minPanel?.[id] ?? 240, vw - 56);  // a panel can never be wider than the screen minus page padding if (w < min) issues.push({ kind: "collapsed-panel", detail: `${id} is only ${Math.round(w)}px wide (min ${min})` });
    }
    return issues;
  }, opts);
}
export const fmt = (issues: Issue[]) => issues.map((i) => `${i.kind}: ${i.detail}`);
