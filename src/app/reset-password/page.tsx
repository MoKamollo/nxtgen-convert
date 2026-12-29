import type { Metadata } from "next";
import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { getPublicConfig } from "@/lib/app-config";
import { RESET_TOKEN } from "@/lib/reset-token";
import { ResetPasswordForm } from "./ResetPasswordForm";

export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

/** The page the emailed link opens. The account service checks the one-time token when the form is sent. */
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const { token } = await searchParams;
  return (
    <AuthShell config={await getPublicConfig()}>
      <h1>Choose a new password</h1>
      <p className="auth-sub"><Link href="/login">Back to sign in</Link></p>
      <ResetPasswordForm token={typeof token === "string" && RESET_TOKEN.test(token) ? token : null} />
    </AuthShell>
  );
}
