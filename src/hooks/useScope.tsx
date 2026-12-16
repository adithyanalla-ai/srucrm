"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

/**
 * Lead scope — the single switch that decides whether every list, count and report shows PRODUCTION leads (the default),
 * TEST leads, or ALL. Test leads (leads.is_synthetic) must never appear in production work queues unless this is changed on purpose.
 */
export type Scope = "PRODUCTION" | "TEST" | "ALL";
export const SCOPES: Scope[] = ["PRODUCTION", "TEST", "ALL"];
const KEY = "sru-crm-scope";

/** Value of leads.is_synthetic to filter on (null = no filter). */
export const scopeFlag = (scope: string): boolean | null => (scope === "TEST" ? true : scope === "ALL" ? null : false);

/** Apply the scope to a PostgREST query builder on a table that has the flag column (default: leads.is_synthetic; for embeds use "leads.is_synthetic"). */
export function withScope<Q extends { eq: (c: string, v: boolean) => Q }>(query: Q, scope: string, column = "is_synthetic"): Q {
  const f = scopeFlag(scope);
  return f === null ? query : query.eq(column, f);
}

type Ctx = { scope: Scope; setScope: (s: Scope) => void; flag: boolean | null };
const ScopeContext = createContext<Ctx>({ scope: "PRODUCTION", setScope: () => undefined, flag: false });

export function ScopeProvider({ children }: { children: React.ReactNode }) {
  const [scope, set] = useState<Scope>("PRODUCTION");
  // A tab always opens in production; the choice only survives a reload of the same tab.
  useEffect(() => { try { const s = sessionStorage.getItem(KEY) as Scope | null; if (s && SCOPES.includes(s)) set(s); } catch { /* ignore */ } }, []);
  const setScope = useCallback((s: Scope) => { set(s); try { sessionStorage.setItem(KEY, s); } catch { /* ignore */ } }, []);
  const value = useMemo(() => ({ scope, setScope, flag: scopeFlag(scope) }), [scope, setScope]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}
export const useScope = () => useContext(ScopeContext);

export const SCOPE_LABEL: Record<Scope, string> = { PRODUCTION: "Production leads", TEST: "Test leads only", ALL: "All leads (incl. test)" };
