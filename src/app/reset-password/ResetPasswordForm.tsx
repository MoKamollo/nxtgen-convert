"use client";
import Link from "next/link";
import { useState } from "react";
import { AuthField, AuthNotice } from "@/components/auth/AuthFields";
import { apiFetch } from "@/lib/org";

const FAILED = "We could not change the password. Please request a new link.";

export function ResetPasswordForm({ token }: { token: string | null }) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(token ? "" : "This reset link is not valid. Please request a new one.");
  const [done, setDone] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (password !== repeat) { setError("Passwords do not match."); return; }
    setLoading(true);
    setError("");
    try {
      const response = await apiFetch("/api/auth/reset-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, password }) });
      const body = await response.json().catch(() => ({}));
      if (response.ok) setDone(true);
      else setError(body.error ?? FAILED);
    } catch {
      setError("Connection error. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  if (done) return <AuthNotice tone="success" icon={false}>Your password has been changed. You can now <Link href="/login">sign in</Link>.</AuthNotice>;
  return (
    <>
      {error && <AuthNotice tone="error" icon={false}>{error}{(!token || /expired/i.test(error)) && <> <Link href="/forgot-password">Request a new link</Link></>}</AuthNotice>}
      {token && (
        <form onSubmit={submit}>
          <AuthField id="password" label="New password (at least 12 characters)" type="password" autoComplete="new-password" required minLength={12} value={password} onChange={setPassword} />
          <AuthField id="repeat" label="Repeat new password" type="password" autoComplete="new-password" required minLength={12} value={repeat} onChange={setRepeat} />
          <button type="submit" disabled={loading} className="auth-primary">{loading ? "Saving..." : "Save new password"}</button>
        </form>
      )}
    </>
  );
}
