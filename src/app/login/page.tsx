import Link from "next/link";
import { AuthShell, LegalLine } from "@/components/auth/AuthShell";
import { getPublicConfig } from "@/lib/app-config";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const config = await getPublicConfig();
  return (
    <AuthShell config={config}>
      <h1>Welcome back</h1>
      <p className="auth-sub">No account? <Link href="/sign-up">Create one</Link></p>
      <LoginForm legal={<LegalLine config={config} lead="By continuing" />} />
    </AuthShell>
  );
}
