"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Mail, User } from "lucide-react";
import { AuthDivider, AuthField, AuthNotice, GoogleButton, PasswordField, PasswordRules, ResendVerification, safeNext } from "@/components/auth/AuthFields";
import { apiFetch } from "@/lib/org";

type Props = {
  initialEmail: string;
  next: string | null;
  choice: { planKey: string | null; billingPeriod: string | null };
  plan: ReactNode;
  legal: ReactNode;
};

export function SignUpForm({ initialEmail, next, choice, plan, legal }: Props) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [exists, setExists] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const planQuery = choice.planKey ? `?${new URLSearchParams({ plan: choice.planKey, billing_period: choice.billingPeriod ?? "monthly" })}` : "";

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setExists(false);
    if (password !== confirm) { setError("Passwords do not match."); return; }
    setError("");
    setLoading(true);
    try {
      const response = await apiFetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password, plan: choice.planKey, billingPeriod: choice.billingPeriod }),
      });
      const data = await response.json();
      if (!response.ok) { setExists(data.code === "account_exists"); setError(data.error ?? "Registration failed. Please try again."); return; }
      if (data.verify) { setSent(true); return; }
      router.push(safeNext(next) ?? safeNext(data.redirect) ?? "/dashboard");
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (sent) return (
    <div className="auth-sent">
      <div className="auth-sent-icon"><Mail size={24} aria-hidden /></div>
      <h1>Check your inbox</h1>
      <p className="auth-sent-lead">We sent a verification link to</p>
      <span className="auth-pill">{email}</span>
      <p className="auth-sent-note">Click the link to activate your account,<br />then come back to sign in.</p>
      <Link href="/login" className="auth-primary">Go to sign in <ArrowRight size={14} aria-hidden /></Link>
      <div className="auth-again"><ResendVerification email={email} /></div>
    </div>
  );

  return (
    <>
      <h1>Create your account</h1>
      <p className="auth-sub">Already have an account? <Link href="/login">Sign in</Link></p>
      {plan}
      {error && <AuthNotice tone="error">{error}{exists && <> <Link href="/login">Sign in</Link></>}</AuthNotice>}
      <GoogleButton href={`/api/auth/google${planQuery}`} />
      <AuthDivider />
      <form onSubmit={handleSubmit}>
        <AuthField id="name" label="Full name" icon={User} type="text" autoComplete="name" required maxLength={120} value={name} onChange={setName} placeholder="Your name" />
        <AuthField id="email" label="Email" icon={Mail} type="email" autoComplete="email" required value={email} onChange={setEmail} placeholder="you@example.com" />
        <div className="auth-with-rules">
          <PasswordField id="password" label="Password" note="(min. 12 characters)" autoComplete="new-password" required minLength={12} value={password} onChange={setPassword} />
          <PasswordRules password={password} />
        </div>
        <PasswordField id="confirm" label="Confirm password" autoComplete="new-password" required minLength={12} value={confirm} onChange={setConfirm} />
        <button type="submit" disabled={loading} className="auth-primary">{loading ? "Creating account..." : <>Create account <ArrowRight size={14} aria-hidden /></>}</button>
      </form>
      {legal}
    </>
  );
}
