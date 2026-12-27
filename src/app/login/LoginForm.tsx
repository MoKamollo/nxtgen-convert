"use client";
import Link from "next/link";
import { Suspense, useState, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthField, AuthNotice, GoogleButton, PasswordField, ResendVerification, safeNext } from "@/components/auth/AuthFields";
import { apiFetch } from "@/lib/org";

const ERRORS: Record<string, string> = {
  missing_token: "The sign-in link is incomplete. Please sign in here.",
  invalid_token: "The sign-in link is invalid or expired. Please sign in here.",
  verification_failed: "The verification link is invalid or expired. Sign in to get a new one.",
  google_cancelled: "Google sign-in was cancelled.",
  invalid_state: "The request expired. Please try again.",
  email_not_verified: "Your Google email is not verified.",
  google_failed: "Google sign-in failed. Please try again.",
  google_unavailable: "Google sign-in is temporarily unavailable.",
};

function Form({ legal }: { legal: ReactNode }) {
  const router = useRouter();
  const params = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [needsVerification, setNeedsVerification] = useState(false);
  const [loading, setLoading] = useState(false);
  const urlError = params.get("error");
  const message = error || (urlError ? ERRORS[urlError] ?? "Something went wrong. Please try again." : "");

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setNeedsVerification(false);
    setLoading(true);
    try {
      const next = safeNext(params.get("next")) ?? "/dashboard";
      const response = await apiFetch(`/api/auth/login?next=${encodeURIComponent(next)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) {
        setNeedsVerification(data.code === "email_not_verified");
        setError(data.error ?? "Sign-in failed. Please try again.");
        return;
      }
      router.push(safeNext(data.redirect) ?? "/dashboard");
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      {params.get("verified") === "1" && !message && <AuthNotice tone="success">Email verified. You can now sign in.</AuthNotice>}
      {message && <AuthNotice tone="error">{message}</AuthNotice>}
      {needsVerification && <div className="mb-4"><ResendVerification email={email} /></div>}
      <form onSubmit={handleSubmit}>
        <AuthField id="email" label="Email address" type="email" autoComplete="email" required value={email} onChange={setEmail} placeholder="you@example.com" />
        <PasswordField id="password" label="Password" autoComplete="current-password" required value={password} onChange={setPassword} placeholder="Your password" />
        <p className="-mt-1 mb-4 text-right"><Link href="/forgot-password" className="auth-link text-xs">Forgot password?</Link></p>
        <button type="submit" disabled={loading} className="auth-primary">{loading ? "Signing in..." : "Sign in"}</button>
      </form>
      <p className="auth-or">or</p>
      <GoogleButton href="/api/auth/google" />
      {legal}
      <p className="auth-foot">Don&apos;t have an account? <Link href="/sign-up" className="auth-link">Create one</Link></p>
    </>
  );
}

export function LoginForm({ legal }: { legal: ReactNode }) {
  return <Suspense><Form legal={legal} /></Suspense>;
}
