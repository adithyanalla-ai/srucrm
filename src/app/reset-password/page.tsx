"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { AuthCard } from "../auth-card";
import { Button, Field, Input } from "@/components/ui/primitives";
import { supabaseBrowser } from "@/lib/supabase/client";

const schema = z.object({
  password: z.string().min(10, "Use at least 10 characters").regex(/[A-Za-z]/, "Include a letter").regex(/\d/, "Include a number"),
  confirm: z.string(),
}).refine((v) => v.password === v.confirm, { path: ["confirm"], message: "Passwords do not match" });
export default function ResetPassword() {
  const router = useRouter(); const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });
  const onSubmit = async (v: z.infer<typeof schema>) => {
    const sb = supabaseBrowser();
    const { data: { user } } = await sb.auth.getUser();
    if (!user) { setError("This reset link is invalid or has expired. Request a new one."); return; }
    const { error: e } = await sb.auth.updateUser({ password: v.password });
    if (e) { setError(e.message); return; }
    await sb.auth.signOut(); router.replace("/login");
  };
  return (
    <AuthCard title="Choose a new password">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-danger">{error}</div>}
        <Field label="New password" error={errors.password?.message} hint="At least 10 characters with a letter and a number."><Input type="password" autoComplete="new-password" {...register("password")} /></Field>
        <Field label="Confirm password" error={errors.confirm?.message}><Input type="password" autoComplete="new-password" {...register("confirm")} /></Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={isSubmitting}>Update password</Button>
      </form>
    </AuthCard>
  );
}
