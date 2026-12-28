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
      if (!response.ok) throw new Error(body.error ?? "We could not send the email right now. Please try again shortly.");
      setSent(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "We could not send the email right now. Please try again shortly.");
    } finally {
      setLoading(false);
    }
  }

  if (sent) return <AuthNotice tone="success" icon={false}>If an account exists for that email, we have sent a link to reset the password. The link works for 1 hour.</AuthNotice>;
  return (
    <>
      {error && <AuthNotice tone="error" icon={false}>{error}</AuthNotice>}
      <form onSubmit={submit}>
        <AuthField id="email" label="Email" type="email" autoComplete="email" required value={email} onChange={setEmail} placeholder="you@example.com" />
        <button type="submit" disabled={loading} className="auth-primary">{loading ? "Sending..." : "Email me a reset link"}</button>
      </form>
    </>
  );
}
