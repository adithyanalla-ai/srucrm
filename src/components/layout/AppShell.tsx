"use client";
import { LeadId } from "@/components/ui/LeadId";
import { PRODUCT, UNIVERSITY } from "@/lib/brand";
import { BrandLockup } from "@/components/brand-lockup";
import Image from "next/image";
import { ActionLink } from "@/components/ui/ActionLink";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { Bell, ChevronsLeft, ChevronsRight, LogOut, Menu, Search, Wifi, WifiOff, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useContainerWidth } from "@/hooks/useContainerWidth";
import { cn, initials, relativeTime } from "@/lib/utils";
import type { Profile, Notification } from "@/lib/types";
import { ADMIN_NAV, COUNSELLOR_MOBILE_NAV, COUNSELLOR_NAV, type NavGroup, type NavItem } from "./nav";
import { unwrap, useNavCounts } from "@/hooks/useData";
import { useRealtimeSync } from "@/hooks/useRealtime";
import { supabaseBrowser } from "@/lib/supabase/client";
import { Input, Skeleton } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { SCOPES, SCOPE_LABEL, ScopeProvider, useScope, withScope, type Scope } from "@/hooks/useScope";
import { FlaskConical } from "lucide-react";

function isActive(item: NavItem, path: string, sp: URLSearchParams) {
  const [p, q] = item.href.split("?");
  if (q) { const want = new URLSearchParams(q); return path === p && [...want].every(([k, v]) => sp.get(k) === v); }
  if (path !== p && !path.startsWith(p + "/")) return false;
  // a plain item is not active when a sibling with a query string owns this URL
  if (path === p && (sp.get("view") || sp.get("tab")) && ["/admin/leads", "/counsellor/leads", "/counsellor/follow-ups"].includes(p)) return false;
  if (p === "/admin/leads" && (path.startsWith("/admin/leads/unassigned") || path.startsWith("/admin/leads/duplicates"))) return false;
  if (p === "/admin/analytics" && path.startsWith("/admin/analytics/campaigns")) return false;
  return true;
}

function NavList({ groups, collapsed, onNavigate }: { groups: NavGroup[]; collapsed: boolean; onNavigate?: () => void }) {
  const path = usePathname(); const sp = useSearchParams(); const { data: counts } = useNavCounts();
  return (
    <nav aria-label="Main" className="scroll-thin flex-1 overflow-y-auto px-2 pb-4">
      {groups.map((g, gi) => (
        <div key={gi} className="mb-3">
          {g.title && !collapsed && <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">{g.title}</p>}
          {g.title && collapsed && gi > 0 && <div className="mx-3 my-2 border-t border-app-border" />}
          <ul className="space-y-0.5">
            {g.items.map((it) => {
              const active = isActive(it, path, sp); const n = it.count ? counts?.[it.count] ?? 0 : 0;
              return (
                <li key={it.href}>
                  <ActionLink href={it.href} onClick={onNavigate} title={collapsed ? it.label : undefined} aria-current={active ? "page" : undefined}
                    className={cn("group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-semibold transition", active ? "bg-brand-yellow text-brand-charcoal shadow-sm" : "text-slate-600 hover:bg-slate-100 hover:text-brand-charcoal", collapsed && "justify-center px-0")}>
                    <it.icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
                    {!collapsed && <span className="flex-1 truncate">{it.label}</span>}
                    {n > 0 && (!collapsed ? (
                      <span className={cn("min-w-[20px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-bold", active ? "bg-brand-charcoal/15 text-brand-charcoal" : it.countTone === "red" ? "bg-danger text-white" : "bg-brand-yellow text-[#B45309]")}>{n > 999 ? "999+" : n}</span>
                    ) : <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-danger" aria-label={`${n} pending`} />)}
                  </ActionLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function GlobalSearch({ base }: { base: string }) {
  const [q, setQ] = useState(""); const [open, setOpen] = useState(false); const router = useRouter(); const box = useRef<HTMLDivElement | null>(null);
  const term = q.trim(); const { scope } = useScope();
  const [sizeRef, boxW] = useContainerWidth<HTMLDivElement>(); const showHint = boxW >= 300;       // the shortcut hint only appears when the field is wide enough to keep the text clear of it
  const { data, isFetching } = useQuery({
    queryKey: ["global-search", scope, term], enabled: term.length >= 2,
    queryFn: async () => {
      const safe = term.replace(/[%,()]/g, " ");
      return unwrap(await withScope(supabaseBrowser().from("leads").select("id, lead_code, full_name, mobile, programme, stage, is_synthetic").is("deleted_at", null), scope).or(`full_name.ilike.%${safe}%,mobile.ilike.%${safe.replace(/\D/g, "") || safe}%,lead_code.ilike.%${safe}%`).limit(8)) as any[];
    },
  });
  useEffect(() => { const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h); }, []);
  useEffect(() => { const h = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); (box.current?.querySelector("input") as HTMLInputElement)?.focus(); } }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, []);
  return (
    <div ref={(n) => { box.current = n; sizeRef(n); }} className="relative min-w-0 max-w-md flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
      <Input aria-label="Search leads" role="combobox" aria-expanded={open} className={cn("truncate pl-9", showHint ? "pr-[4.5rem]" : "pr-3")} placeholder={boxW >= 230 ? "Search name, phone or lead ID…" : "Search leads…"} value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); if (e.key === "Enter" && data?.[0]) { router.push(`${base}/leads/${data[0].id}`); setOpen(false); } }} />
      {showHint && <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 whitespace-nowrap rounded border border-app-border bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">Ctrl K</kbd>}
      {open && term.length >= 2 && (
        <div className="absolute left-0 right-0 top-11 z-30 overflow-hidden rounded-xl border border-app-border bg-white shadow-xl">
          {isFetching && !data ? <div className="space-y-2 p-3"><Skeleton className="h-8" /><Skeleton className="h-8" /></div>
            : data?.length ? <ul role="listbox">{data.map((l) => (
              <li key={l.id}><ActionLink href={`${base}/leads/${l.id}`} onClick={() => { setOpen(false); setQ(""); }} className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-slate-50">
                <span className="min-w-0"><span className="block truncate font-semibold">{l.full_name}</span><span className="block truncate text-xs text-app-muted"><LeadId code={l.lead_code} className="mr-1" />{l.mobile ?? "no mobile"} · {l.programme ?? "—"}</span></span>
              </ActionLink></li>))}</ul>
              : <p className="px-3 py-4 text-center text-xs text-app-muted">No leads match “{term}”.</p>}
        </div>
      )}
    </div>
  );
}

function NotificationBell({ base }: { base: string }) {
  const [open, setOpen] = useState(false); const qc = useQueryClient(); const router = useRouter(); const ref = useRef<HTMLDivElement>(null); const { toast } = useToast();
  const { data: counts } = useNavCounts();
  const { scope } = useScope();
  const { data } = useQuery({ queryKey: ["notifications", "bell", scope], enabled: open, queryFn: async () => {
    const f = scope === "TEST" ? true : scope === "ALL" ? null : false;
    // system notifications (no lead) are shown in every scope; lead notifications follow the lead's scope
    const rows = unwrap(await supabaseBrowser().from("notifications").select("*, leads(is_synthetic, lead_code)").order("created_at", { ascending: false }).limit(40)) as (Notification & { leads?: { is_synthetic: boolean; lead_code?: string } | null })[];
    return rows.filter((n) => f === null || !n.lead_id || n.leads?.is_synthetic === f).slice(0, 12);
  } });
  useEffect(() => { const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h); }, []);
  const unread = counts?.unread_notifications ?? 0;
  const markAll = async () => { const { error } = await supabaseBrowser().rpc("crm_mark_notifications_read", { p_ids: null }); if (error) toast("error", error.message); qc.invalidateQueries({ queryKey: ["notifications"] }); qc.invalidateQueries({ queryKey: ["nav-counts"] }); };
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} aria-expanded={open} className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100">
        <Bell className="h-[18px] w-[18px]" />{unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[9px] font-bold text-white ring-2 ring-white">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-11 z-30 w-[min(22rem,calc(100vw-1.5rem))] overflow-hidden rounded-xl border border-app-border bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-app-border px-3 py-2"><p className="text-sm font-bold">Notifications</p>{unread > 0 && <button onClick={markAll} className="text-xs font-semibold text-brand-charcoal hover:underline">Mark all read</button>}</div>
          <ul className="max-h-96 divide-y divide-app-border overflow-y-auto">
            {!data ? <li className="space-y-2 p-3"><Skeleton className="h-10" /><Skeleton className="h-10" /></li>
              : data.length === 0 ? <li className="px-3 py-8 text-center text-xs text-app-muted">You’re all caught up.</li>
              : data.map((n) => (
                <li key={n.id}><button onClick={async () => { setOpen(false); if (!n.is_read) { await supabaseBrowser().rpc("crm_mark_notifications_read", { p_ids: [n.id] }); qc.invalidateQueries({ queryKey: ["nav-counts"] }); qc.invalidateQueries({ queryKey: ["notifications"] }); } if (n.link) router.push(n.link); }}
                  className={cn("flex w-full gap-2 px-3 py-2.5 text-left hover:bg-slate-50", !n.is_read && "bg-brand-cream/60")}>
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", n.is_read ? "bg-transparent" : "bg-brand-yellow")} />
                  <span className="min-w-0 flex-1"><span className="block text-[13px] font-semibold leading-tight">{n.title} <LeadId code={n.leads?.lead_code} className="ml-1" /></span>{n.body && <span className="block truncate text-xs text-app-muted">{n.body}</span>}<span className="text-[11px] text-slate-400">{relativeTime(n.created_at)}</span></span>
                </button></li>))}
          </ul>
          <ActionLink href={`${base}/notifications`} onClick={() => setOpen(false)} className="block border-t border-app-border px-3 py-2 text-center text-xs font-semibold text-brand-charcoal hover:bg-slate-50">View all notifications</ActionLink>
        </div>
      )}
    </div>
  );
}

function ScopeSwitcher({ className }: { className?: string }) {
  const { scope, setScope } = useScope();
  return (
    <label className={cn("inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-semibold",className, scope === "PRODUCTION" ? "border-app-border bg-white text-slate-600" : "border-brand-yellow bg-brand-cream text-[#B45309]")}>
      <FlaskConical className="h-3.5 w-3.5" aria-hidden /><span className="sr-only">Lead data</span>
      <select aria-label="Lead data scope" value={scope} onChange={(e) => setScope(e.target.value as Scope)} className="w-full min-w-0 bg-transparent text-[11px] font-semibold outline-none">
        {SCOPES.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
      </select>
    </label>
  );
}
function TestingBanner() {
  const { scope, setScope } = useScope();
  if (scope === "PRODUCTION") return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-yellow bg-brand-cream px-4 py-1.5 text-xs font-semibold text-[#B45309]">
      <span><FlaskConical className="mr-1 inline h-3.5 w-3.5" aria-hidden />Testing mode — {scope === "TEST" ? "showing test leads only" : "showing production AND test leads"}. Production work queues are not affected.</span>
      <button onClick={() => setScope("PRODUCTION")} className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-brand-charcoal shadow-sm hover:bg-slate-50">Back to production</button>
    </div>
  );
}

function Shell({ profile, children }: { profile: Profile; children: React.ReactNode }) {
  const admin = profile.role === "ADMIN"; const base = admin ? "/admin" : "/counsellor";
  const [collapsed, setCollapsed] = useState(false); const [mobileOpen, setMobileOpen] = useState(false); const router = useRouter(); const path = usePathname();
  const live = useRealtimeSync(profile.id);
  useEffect(() => { try { setCollapsed(localStorage.getItem("sru-sidebar") === "1"); } catch { /* ignore */ } }, []);
  useEffect(() => setMobileOpen(false), [path]);
  const toggle = () => setCollapsed((c) => { try { localStorage.setItem("sru-sidebar", c ? "0" : "1"); } catch { /* ignore */ } return !c; });
  const signOut = async () => { await supabaseBrowser().auth.signOut(); router.replace("/login"); router.refresh(); };
  const groups = admin ? ADMIN_NAV : COUNSELLOR_NAV;
  const { data: counts } = useNavCounts();

  const Brand = ({ small }: { small?: boolean }) => (
    <div className="px-3 pb-2 pt-4">
      <ActionLink href={`${base}/dashboard`} aria-label={`${PRODUCT.name} ${PRODUCT.attribution}`} className="flex">
        {small ? <Image src={PRODUCT.logo.src} alt="" width={PRODUCT.logo.width} height={PRODUCT.logo.height} className="h-auto w-[44px]" priority /> : <BrandLockup size="sm" />}
      </ActionLink>
      {!small && (
        <div className="mt-3 flex items-center gap-2 rounded-lg border border-app-border bg-app-bg px-2 py-1.5">
          <Image src={UNIVERSITY.logo.src} alt="" width={28} height={28} className="h-7 w-7 shrink-0 rounded-full" />
          <div className="font-uni leading-tight"><p className="text-[10px] font-bold text-brand-charcoal">{UNIVERSITY.name}</p><p className="text-[9px] font-medium text-app-muted">{UNIVERSITY.session}</p></div>
        </div>
      )}
    </div>
  );
  return (
    <div className="flex min-h-screen">
      <aside className={cn("sticky top-0 hidden h-screen shrink-0 flex-col border-r border-app-border bg-white transition-[width] duration-200 lg:flex", collapsed ? "w-[68px]" : "w-64")}>
        <Brand small={collapsed} />
        <Suspense fallback={<div className="p-3"><Skeleton className="h-64" /></div>}><NavList groups={groups} collapsed={collapsed} /></Suspense>
        <button onClick={toggle} className="m-2 flex items-center justify-center gap-2 rounded-lg py-2 text-xs font-semibold text-slate-500 hover:bg-slate-100" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" />Collapse</>}
        </button>
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden"><div className="absolute inset-0 bg-brand-charcoal/40" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] animate-slidein-left flex-col bg-white shadow-2xl">
            <div className="flex items-center justify-between pr-2"><Brand /><button onClick={() => setMobileOpen(false)} className="rounded-md p-2 hover:bg-slate-100" aria-label="Close menu"><X className="h-4 w-4" /></button></div>
            <Suspense fallback={null}><NavList groups={groups} collapsed={false} onNavigate={() => setMobileOpen(false)} /></Suspense>
            <div className="space-y-2 border-t border-app-border p-3 sm:hidden">
              <p className="truncate text-xs font-bold" title={profile.full_name}>{profile.full_name} <span className="font-semibold text-app-muted">· {admin ? "Administrator" : "Counsellor"}</span></p>
              <ScopeSwitcher className="w-full" />
              <button onClick={signOut} className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-app-border text-xs font-semibold text-slate-600 hover:bg-slate-50"><LogOut className="h-4 w-4" />Sign out</button>
            </div>
          </aside></div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-app-border bg-white/90 px-3 backdrop-blur sm:gap-3 sm:px-5">
          <button onClick={() => setMobileOpen(true)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Open menu"><Menu className="h-5 w-5" /></button>
          <GlobalSearch base={base} />
          <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
            <span className={cn("hidden h-8 shrink-0 items-center gap-1.5 rounded-full px-2 text-[11px] font-semibold md:inline-flex", live === "live" ? "bg-green-50 text-ok" : "bg-amber-50 text-warn")} role="status" title={live === "live" ? "Receiving live updates" : "Reconnecting — changes will be reconciled automatically"}>
              {live === "live" ? <Wifi className="h-3.5 w-3.5 shrink-0" /> : <WifiOff className="h-3.5 w-3.5 shrink-0" />}<span className="hidden xl:inline">{live === "live" ? "Live" : live === "connecting" ? "Connecting" : "Reconnecting"}</span><span className="sr-only xl:hidden">{live === "live" ? "Live" : "Reconnecting"}</span>
            </span>
            <ScopeSwitcher className="hidden w-[8.5rem] sm:inline-flex xl:w-[10.5rem]" />
            <NotificationBell base={base} />
            <div className="flex shrink-0 items-center gap-2 border-l border-app-border pl-2 sm:pl-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-yellow text-xs font-bold text-brand-charcoal" aria-hidden>{initials(profile.full_name)}</span>
              <div className="hidden min-w-0 max-w-[9rem] leading-tight lg:block xl:max-w-[12rem]"><p className="truncate text-[13px] font-bold" title={profile.full_name}>{profile.full_name}</p><span className="block text-[10px] font-semibold text-app-muted">{admin ? "Administrator" : "Counsellor"}</span></div>
              <button onClick={signOut} className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-danger sm:flex" aria-label="Sign out"><LogOut className="h-4 w-4" /></button>
            </div>
          </div>
        </header>
        <TestingBanner />
        <main id="main" className={cn("mx-auto w-full min-w-0 max-w-[1500px] flex-1 px-3 py-5 sm:px-6", !admin && "pb-24 lg:pb-8")}>{children}</main>
        {!admin && (
          <nav aria-label="Primary" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-app-border bg-white pb-[env(safe-area-inset-bottom)] lg:hidden">
            {COUNSELLOR_MOBILE_NAV.map((it) => {
              const active = path === it.href || path.startsWith(it.href + "/"); const n = it.count ? counts?.[it.count] ?? 0 : 0;
              return <ActionLink key={it.href} href={it.href} aria-current={active ? "page" : undefined} className={cn("relative flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold", active ? "text-brand-charcoal" : "text-slate-500")}>
                <it.icon className="h-5 w-5" />{it.label}{n > 0 && <span className="absolute right-[calc(50%-18px)] top-1.5 min-w-4 rounded-full bg-danger px-1 text-center text-[9px] font-bold text-white">{n > 99 ? "99+" : n}</span>}
              </ActionLink>;
            })}
          </nav>
        )}
      </div>
    </div>
  );
}
export function AppShell(props: { profile: Profile; children: React.ReactNode }) { return <ScopeProvider><Shell {...props} /></ScopeProvider>; }
