"use client";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AuthCard } from "../auth-card";
import { Button, Field, Input } from "@/components/ui/primitives";
import { supabaseBrowser } from "@/lib/supabase/client";

const schema = z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email address"), password: z.string().min(1, "Enter your password") });
type V = z.infer<typeof schema>;

function Form() {
  const router = useRouter(); const sp = useSearchParams(); const [error, setError] = useState<string | null>(
    sp.get("error") === "inactive" ? "Your account is inactive or has no CRM profile. Contact an administrator." : sp.get("error") === "config" ? "The CRM is not configured yet. An administrator must set the Supabase environment variables." : null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<V>({ resolver: zodResolver(schema) });
  const onSubmit = async (v: V) => {
    setError(null);
    const sb = supabaseBrowser();
    const { data, error: e } = await sb.auth.signInWithPassword(v);
    if (e || !data.user) { setError("Incorrect email or password."); return; }
    const { data: prof } = await sb.from("user_profiles").select("role, is_active").eq("id", data.user.id).maybeSingle();
    if (!prof || !prof.is_active) { await sb.auth.signOut(); setError("Your account is inactive or has no CRM profile. Contact an administrator."); return; }
    const next = sp.get("next");
    const safe = next && next.startsWith(prof.role === "ADMIN" ? "/admin" : "/counsellor") ? next : null;
    router.replace(safe ?? (prof.role === "ADMIN" ? "/admin/dashboard" : "/counsellor/dashboard"));
    router.refresh();
  };
  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-danger">{error}</div>}
      <Field label="Email" error={errors.email?.message}><Input type="email" autoComplete="username" autoFocus {...register("email")} /></Field>
      <Field label="Password" error={errors.password?.message}><Input type="password" autoComplete="current-password" {...register("password")} /></Field>
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={isSubmitting}>Sign in</Button>
      <p className="text-center text-xs"><Link href="/forgot-password" className="font-semibold text-brand-charcoal hover:underline">Forgot password?</Link></p>
    </form>
  );
}
export default function LoginPage() {
  return <AuthCard title="Sign in" subtitle="Use the email and password issued by your administrator."><Suspense><Form /></Suspense></AuthCard>;
}
