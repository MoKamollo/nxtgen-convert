"use client";
import { useState } from "react";
import { AlertCircle, Check, Eye, EyeOff, Lock, type LucideIcon } from "lucide-react";
import { apiFetch } from "@/lib/org";

type FieldProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> & {
  id: string; label: string; value: string; onChange: (value: string) => void; icon?: LucideIcon; note?: string;
};

export function AuthField({ id, label, value, onChange, icon: Icon, note, children, ...props }: FieldProps) {
  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}{note && <> <span className="auth-note">{note}</span></>}</label>
      <div className="auth-input">
        {Icon && <Icon size={14} aria-hidden className="auth-icon" />}
        <input {...props} id={id} value={value} onChange={(event) => onChange(event.target.value)} className={Icon ? undefined : "auth-plain"} />
        {children}
      </div>
    </div>
  );
}

export function PasswordField(props: FieldProps) {
  const [visible, setVisible] = useState(false);
  return (
    <AuthField placeholder="••••••••••••" icon={Lock} {...props} type={visible ? "text" : "password"}>
      <button type="button" onClick={() => setVisible((current) => !current)} aria-label={visible ? "Hide password" : "Show password"} className="auth-reveal">
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </AuthField>
  );
}

export function PasswordRules({ password }: { password: string }) {
  const rules: Array<[string, boolean]> = [["At least 12 characters", password.length >= 12], ["Mix of letters and numbers", /[a-z]/i.test(password) && /\d/.test(password)]];
  return <div className="auth-rules">{rules.map(([text, met]) => <div key={text} className={met ? "auth-rule-met" : undefined}><Check size={11} strokeWidth={2.5} aria-hidden />{text}</div>)}</div>;
}

export function AuthNotice({ tone, icon = true, children }: { tone: "error" | "success" | "plain"; icon?: boolean; children: React.ReactNode }) {
  const Icon = tone === "error" ? AlertCircle : Check;
  return <div role={tone === "error" ? "alert" : "status"} className={`auth-notice auth-notice-${tone}`}>{icon && <Icon size={14} aria-hidden className="shrink-0" />}<div>{children}</div></div>;
}

export function AuthDivider() {
  return <div className="auth-or"><span>or</span></div>;
}

export function GoogleButton({ href }: { href: string }) {
  return (
    <a href={href} className="auth-google">
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
      </svg>
      Continue with Google
    </a>
  );
}

export function ResendVerification({ email, primary = false }: { email: string; primary?: boolean }) {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");
  async function resend() {
    setState("sending");
    setError("");
    try {
      const response = await apiFetch("/api/auth/resend-verification", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? "We could not send the email right now. Please try again shortly.");
      setState("sent");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "We could not send the email right now. Please try again shortly.");
      setState("idle");
    }
  }
  if (state === "sent") return <AuthNotice tone="success" icon={false}>If that account still needs confirming, a new confirmation link is on its way. Please check your inbox.</AuthNotice>;
  return (
    <>
      {error && <AuthNotice tone="error">{error}</AuthNotice>}
      <button type="button" onClick={() => void resend()} disabled={state !== "idle" || !email} className={primary ? "auth-primary auth-resend" : "auth-google"}>
        {state === "sending" ? "Sending..." : "Send me a new confirmation link"}
      </button>
    </>
  );
}

/** Only a path inside this app is a safe place to go after signing in. */
export function safeNext(value: string | null | undefined): string | null {
  return value && /^\/(?![/\\])/.test(value) ? value : null;
}
