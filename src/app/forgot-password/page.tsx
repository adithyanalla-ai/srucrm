"use client";
import Link from "next/link";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AuthCard } from "../auth-card";
import { Button, Field, Input } from "@/components/ui/primitives";
import { supabaseBrowser } from "@/lib/supabase/client";

const schema = z.object({ email: z.string().trim().toLowerCase().email("Enter a valid email address") });
export default function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  const onSubmit = async ({ email }: z.infer<typeof schema>) => {
    await supabaseBrowser().auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/auth/callback?next=/reset-password` });
    setSent(true);                         // identical response whether or not the account exists (no account enumeration)
  };
  return (
    <AuthCard title="Reset your password" subtitle="We will email a secure reset link if the address belongs to an account.">
      {sent ? <div role="status" className="rounded-lg border border-green-200 bg-green-50 px-3 py-3 text-sm text-ok">If that email is registered, a reset link is on its way. The link expires soon, so use it promptly.</div> : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <Field label="Email" error={errors.email?.message}><Input type="email" autoComplete="email" autoFocus {...register("email")} /></Field>
          <Button type="submit" variant="primary" size="lg" className="w-full" loading={isSubmitting}>Send reset link</Button>
        </form>)}
      <p className="mt-4 text-center text-xs"><Link href="/login" className="font-semibold text-brand-charcoal hover:underline">Back to sign in</Link></p>
    </AuthCard>
  );
}
