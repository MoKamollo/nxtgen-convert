"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AuthField, AuthNotice, GoogleButton, PasswordField, ResendVerification, safeNext } from "@/components/auth/AuthFields";
import { apiFetch } from "@/lib/org";

type Props = {
  initialEmail: string;
  next: string | null;
  choice: { planKey: string | null; billingPeriod: string | null };
  intro: ReactNode;
  legal: ReactNode;
};

export function SignUpForm({ initialEmail, next, choice, intro, legal }: Props) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const plan = choice.planKey ? `?${new URLSearchParams({ plan: choice.planKey, billing_period: choice.billingPeriod ?? "monthly" })}` : "";

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const response = await apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password, plan: choice.planKey, billingPeriod: choice.billingPeriod }),
      });
      const data = await response.json();
      if (!response.ok) { setError(data.error ?? "Registration failed. Please try again."); return; }
      if (data.verify) { setSent(true); return; }
      router.push(safeNext(next) ?? safeNext(data.redirect) ?? "/dashboard");
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (sent) return (
    <>
      <h1>Check your inbox</h1>
      <p className="auth-sub">We sent a verification link to <strong className="text-white">{email}</strong>. Open it to activate your account, then sign in.</p>
      <ResendVerification email={email} />
      <p className="auth-foot">Already verified? <Link href="/login" className="auth-link">Sign in</Link></p>
    </>
  );

  return (
    <>
      {intro}
      {error && <AuthNotice tone="error">{error}</AuthNotice>}
      <form onSubmit={handleSubmit}>
        <AuthField id="name" label="Full name" type="text" autoComplete="name" required maxLength={120} value={name} onChange={setName} placeholder="Jane Smith" />
        <AuthField id="email" label="Email address" type="email" autoComplete="email" required value={email} onChange={setEmail} placeholder="you@example.com" />
        <PasswordField id="password" label="Password" autoComplete="new-password" required minLength={12} value={password} onChange={setPassword} placeholder="12 characters minimum" hint="Minimum 12 characters." />
        <button type="submit" disabled={loading} className="auth-primary">{loading ? "Creating account..." : "Create account"}</button>
      </form>
      {legal}
      <p className="auth-or">or</p>
      <GoogleButton href={`/api/auth/google${plan}`} />
      <p className="auth-foot">Already have an account? <Link href="/login" className="auth-link">Sign in</Link></p>
    </>
  );
}
