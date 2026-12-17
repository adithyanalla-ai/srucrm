"use client";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Input } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import type { AppData, FieldDef } from "@/lib/applications/template";

/** Searchable dropdown. `allowCustom` lets the user keep text that is not in the list (e.g. a district not suggested). */
export function SearchSelect({ value, onChange, options, placeholder, allowCustom, id, invalid }: { value: string; onChange: (v: string) => void; options: string[]; placeholder?: string; allowCustom?: boolean; id?: string; invalid?: boolean }) {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(""); const ref = useRef<HTMLDivElement>(null); const list = useId();
  useEffect(() => { const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h); }, []);
  const shown = useMemo(() => { const t = q.trim().toLowerCase(); return (t ? options.filter((o) => o.toLowerCase().includes(t)) : options).slice(0, 60); }, [q, options]);
  return (
    <div ref={ref} className="relative">
      <div className="relative"><Input id={id} role="combobox" aria-expanded={open} aria-controls={list} aria-invalid={invalid || undefined} autoComplete="off" placeholder={placeholder ?? "Search…"} value={open ? q : value}
        onFocus={() => { setQ(""); setOpen(true); }} onChange={(e) => { setQ(e.target.value); setOpen(true); if (allowCustom) onChange(e.target.value); }}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); if (e.key === "Enter" && open) { e.preventDefault(); if (shown[0] && !allowCustom) { onChange(shown[0]); setOpen(false); } else setOpen(false); } }} className={invalid ? "border-danger" : undefined} />
        <ChevronDown className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-app-muted" /></div>
      {open && <ul id={list} role="listbox" className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-app-border bg-white py-1 shadow-lg">
        {shown.length === 0 && <li className="px-3 py-2 text-xs text-app-muted">{allowCustom && q ? `Use “${q}”` : "No match"}</li>}
        {shown.map((o) => <li key={o} role="option" aria-selected={o === value}><button type="button" className={cn("flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-brand-cream", o === value && "font-semibold")} onClick={() => { onChange(o); setOpen(false); }}>{o}{o === value && <Check className="h-3.5 w-3.5 text-brand-accent" />}</button></li>)}
      </ul>}
    </div>
  );
}

const pill = "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm transition has-[:checked]:border-brand-yellow has-[:checked]:bg-brand-cream has-[:checked]:font-semibold hover:border-slate-300 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-yellow";
export function RadioPills({ name, options, value, onChange, invalid }: { name: string; options: { v: string; l: string }[]; value: string; onChange: (v: string) => void; invalid?: boolean }) {
  return <div role="radiogroup" aria-invalid={invalid || undefined} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{options.map((o) => <label key={o.v} className={cn(pill, invalid ? "border-danger/60" : "border-app-border")}><input type="radio" name={name} value={o.v} checked={value === o.v} onChange={() => onChange(o.v)} className="h-4 w-4 accent-[#FFC914]" />{o.l}</label>)}</div>;
}
export function CheckPills({ options, value, onChange }: { options: { v: string; l: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">{options.map((o) => <label key={o.v} className={cn(pill, "border-app-border")}><input type="checkbox" checked={value.includes(o.v)} onChange={(e) => onChange(e.target.checked ? [...value, o.v] : value.filter((x) => x !== o.v))} className="h-4 w-4 accent-[#FFC914]" />{o.l}</label>)}</div>;
}

export interface Lookups { programmes: string[]; states: string[]; districts: string[] }
/** Renders one template field from its definition (radio, checkbox group, date, searchable dropdown or text). */
export function FieldInput({ def, data, set, error, lookups }: { def: FieldDef; data: AppData; set: (name: string, v: string | boolean | string[]) => void; error?: string; lookups: Lookups }) {
  const id = `f-${def.name}`; const v = data[def.name];
  const str = typeof v === "string" ? v : ""; const invalid = !!error;
  let input: React.ReactNode;
  switch (def.kind) {
    case "radio": input = <RadioPills name={def.name} options={def.options!} value={str} onChange={(x) => set(def.name, x)} invalid={invalid} />; break;
    case "multi": input = <CheckPills options={def.options!} value={Array.isArray(v) ? v : []} onChange={(x) => set(def.name, x)} />; break;
    case "checkbox": return (
      <div><label className={cn(pill, invalid ? "border-danger/60" : "border-app-border", "items-start")}><input id={id} type="checkbox" checked={v === true} onChange={(e) => set(def.name, e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#FFC914]" /><span>{def.label}{!def.optional && <span className="text-danger"> *</span>}</span></label>{error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}</div>);
    case "date": input = <Input id={id} type="date" max={new Date().toISOString().slice(0, 10)} min="1940-01-01" value={str} onChange={(e) => set(def.name, e.target.value)} aria-invalid={invalid || undefined} />; break;
    case "programme": input = <SearchSelect id={id} value={str} onChange={(x) => set(def.name, x)} options={lookups.programmes} allowCustom placeholder="Search programmes" invalid={invalid} />; break;
    case "state": input = <SearchSelect id={id} value={str} onChange={(x) => set(def.name, x)} options={lookups.states} placeholder="Search states" invalid={invalid} />; break;
    case "district": input = <SearchSelect id={id} value={str} onChange={(x) => set(def.name, x)} options={lookups.districts} allowCustom placeholder="Search or type district" invalid={invalid} />; break;
    case "tel": input = <Input id={id} inputMode="numeric" autoComplete="off" maxLength={def.maxLen} value={str} onChange={(e) => set(def.name, e.target.value.replace(/\D/g, "").slice(0, def.maxLen))} aria-invalid={invalid || undefined} className={invalid ? "border-danger" : undefined} />; break;
    case "email": input = <Input id={id} type="email" inputMode="email" maxLength={def.maxLen} value={str} onChange={(e) => set(def.name, e.target.value.trim())} aria-invalid={invalid || undefined} className={invalid ? "border-danger" : undefined} />; break;
    default: input = <Input id={id} maxLength={def.maxLen} value={str} onChange={(e) => set(def.name, e.target.value)} aria-invalid={invalid || undefined} className={invalid ? "border-danger" : undefined} />;
  }
  return (
    <div className={def.half ? "" : "sm:col-span-2"}>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-brand-charcoal">{def.label}{def.optional ? <span className="ml-1 font-normal text-app-muted">(optional)</span> : <span className="text-danger"> *</span>}</label>
      {def.hint && <p className="mb-1 text-[11px] text-app-muted">{def.hint}</p>}
      {input}{error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}
