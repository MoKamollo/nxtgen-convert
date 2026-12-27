import type { ReactNode } from "react";
import { BrandLogo } from "@/components/ui/BrandLogo";
import type { PublicConfig } from "@/lib/app-config";

/** The card shared by sign in, sign up and password reset. Its look lives in the auth theme in globals.css. */
export function AuthShell({ config, label, children }: { config: PublicConfig; label: string; children: ReactNode }) {
  const logo = <BrandLogo src={config.logoOnDark} alt={config.brandName} className="h-auto w-[140px]" />;
  return (
    <main className="auth-page" style={config.authBackground ? { backgroundImage: `url("${encodeURI(config.authBackground)}")` } : undefined}>
      <div className="auth-card">
        {config.marketingUrl ? <a href={config.marketingUrl} className="inline-block">{logo}</a> : logo}
        <p className="auth-label">{label}</p>
        {children}
      </div>
    </main>
  );
}

export function LegalLine({ config, lead }: { config: PublicConfig; lead: string }) {
  const terms = config.termsUrl ? <a href={config.termsUrl} target="_blank" rel="noreferrer">Terms of Use</a> : "Terms of Use";
  const privacy = config.privacyUrl ? <a href={config.privacyUrl} target="_blank" rel="noreferrer">Privacy Policy</a> : "Privacy Policy";
  return <p className="auth-legal">{lead} you agree to the {terms} and {privacy}.</p>;
}
