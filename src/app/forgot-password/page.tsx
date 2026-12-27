import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { getPublicConfig } from "@/lib/app-config";
import { ForgotPasswordForm } from "./ForgotPasswordForm";

export const metadata: Metadata = { title: "Forgot password" };
export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage() {
  return (
    <AuthShell config={await getPublicConfig()} label="Reset password">
      <h1>Reset your password</h1>
      <p className="auth-sub">Enter your email and we will send you a secure reset link.</p>
      <ForgotPasswordForm />
      <p className="auth-foot">Remembered it? <Link href="/login" className="auth-link">Back to sign in</Link></p>
    </AuthShell>
  );
}
