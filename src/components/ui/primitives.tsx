"use client";
import * as React from "react";
import { Loader2, AlertTriangle, Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger" | "outline"; size?: "sm" | "md" | "lg" | "icon"; loading?: boolean };
export const Button = React.forwardRef<HTMLButtonElement, BtnProps>(function Button({ className, variant = "secondary", size = "md", loading, disabled, children, ...p }, ref) {
  const v = {
    primary: "bg-brand-yellow text-brand-charcoal shadow-sm hover:brightness-110 active:brightness-95 border-transparent",
    secondary: "bg-white text-brand-charcoal border-app-border hover:bg-slate-50",
    outline: "bg-transparent text-brand-charcoal border-app-border hover:bg-white",
    ghost: "bg-transparent text-app-muted border-transparent hover:bg-slate-100 hover:text-brand-charcoal",
    danger: "bg-danger text-white border-transparent hover:brightness-110",
  }[variant];
  const s = { sm: "h-8 px-2.5 text-xs gap-1.5", md: "h-9 px-3.5 text-sm gap-2", lg: "h-11 px-5 text-sm gap-2", icon: "h-9 w-9 p-0" }[size];
  return (
    <button ref={ref} disabled={disabled || loading} aria-busy={loading || undefined}
      className={cn("inline-flex max-w-full shrink-0 select-none items-center justify-center whitespace-nowrap rounded-lg border font-semibold transition disabled:cursor-not-allowed disabled:opacity-50", v, s, className)} {...p}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}{children}
    </button>
  );
});

const field = "w-full rounded-lg border border-app-border bg-white px-3 text-sm text-brand-charcoal placeholder:text-slate-400 transition focus:border-brand-yellow focus:outline-none focus:ring-2 focus:ring-brand-yellow/40 disabled:bg-slate-50 disabled:text-slate-500";
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(field, "h-9", className)} {...p} />;
});
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cn(field, "min-h-[84px] py-2", className)} {...p} />;
});
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...p }, ref) {
  return <select ref={ref} className={cn(field, "h-9 appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%23667085%22 stroke-width=%222.5%22><path d=%22m6 9 6 6 6-6%22/></svg>')] bg-[length:12px] bg-[right_10px_center] bg-no-repeat pr-8", className)} {...p}>{children}</select>;
});
export function Label({ children, className, ...p }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("mb-1 block text-xs font-semibold text-app-muted", className)} {...p}>{children}</label>;
}
export function Field({ label, error, hint, children, className }: { label: string; error?: string; hint?: string; children: React.ReactNode; className?: string }) {
  const auto = React.useId();
  // Associate the label with its control (accessible name, click-to-focus) when the field wraps exactly one element that has no id of its own.
  const only = React.Children.count(children) === 1 && React.isValidElement(children) && children.type !== React.Fragment && (typeof children.type !== "string" || ["input", "select", "textarea"].includes(children.type)) ? (children as React.ReactElement<{ id?: string }>) : null;
  const id = only ? only.props.id ?? auto : undefined;
  return (
    <div className={className}>
      <Label htmlFor={id}>{label}</Label>{only && !only.props.id ? React.cloneElement(only, { id }) : children}
      {error ? <p role="alert" className="mt-1 text-xs text-danger">{error}</p> : hint ? <p className="mt-1 text-xs text-app-muted">{hint}</p> : null}
    </div>
  );
}
export function Card({ className, children, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("rounded-xl border border-app-border bg-white shadow-card", className)} {...p}>{children}</div>;
}
export function CardHeader({ title, action, subtitle }: { title: string; action?: React.ReactNode; subtitle?: string }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-app-border px-4 py-3">
      <div><h3 className="text-sm font-bold text-brand-charcoal">{title}</h3>{subtitle && <p className="mt-0.5 text-xs text-app-muted">{subtitle}</p>}</div>{action}
    </div>
  );
}
export const Skeleton = ({ className }: { className?: string }) => <div className={cn("skeleton", className)} aria-hidden />;
export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cn("h-4 w-4 animate-spin text-app-muted", className)} aria-label="Loading" />;

export function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-brand-cream text-brand-accent">{icon ?? <Inbox className="h-5 w-5" />}</div>
      <p className="text-sm font-bold text-brand-charcoal">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs leading-relaxed text-app-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-red-50 text-danger"><AlertTriangle className="h-5 w-5" /></div>
      <p className="text-sm font-bold text-brand-charcoal">Something went wrong</p>
      <p className="mt-1 max-w-sm text-xs text-app-muted">{message || "We could not load this data. Your changes are safe — please try again."}</p>
      {onRetry && <Button className="mt-4" size="sm" onClick={onRetry}>Try again</Button>}
    </div>
  );
}
export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1 basis-72"><h1 className="break-words text-xl font-bold tracking-tight text-brand-charcoal">{title}</h1>{description && <p className="mt-0.5 max-w-3xl text-sm text-app-muted">{description}</p>}</div>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2 max-sm:w-full max-sm:[&_button]:h-auto max-sm:[&_button]:min-h-9 max-sm:[&_button]:whitespace-normal max-sm:[&_button]:py-1.5 max-sm:[&_button]:text-left">{actions}</div>}
    </div>
  );
}
