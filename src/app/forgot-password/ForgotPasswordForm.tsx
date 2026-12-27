"use client";
import { useState } from "react";
import { AuthField, AuthNotice } from "@/components/auth/AuthFields";
import { apiFetch } from "@/lib/org";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/auth/forgot-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "Could not send the reset link. Try again later.");
      setSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send the reset link. Try again later.");
    } finally {
      setLoading(false);
    }
  }

  if (sent) return <AuthNotice tone="success">If an account exists for {email}, a reset link is on its way. It may take a few minutes to arrive.</AuthNotice>;
  return (
    <form onSubmit={submit}>
      {error && <AuthNotice tone="error">{error}</AuthNotice>}
      <AuthField id="email" label="Email address" type="email" autoComplete="email" required value={email} onChange={setEmail} placeholder="you@example.com" />
      <button type="submit" disabled={loading} className="auth-primary">{loading ? "Sending..." : "Send reset link"}</button>
    </form>
  );
}
