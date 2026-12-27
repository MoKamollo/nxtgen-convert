import { AuthShell, LegalLine } from "@/components/auth/AuthShell";
import { getPublicConfig } from "@/lib/app-config";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const config = await getPublicConfig();
  return (
    <AuthShell config={config} label="Sign in">
      <h1>Welcome back</h1>
      <p className="auth-sub">Sign in to continue to your {config.brandName || "account"} workspace.</p>
      <LoginForm legal={<LegalLine config={config} lead="By continuing" />} />
    </AuthShell>
  );
}
