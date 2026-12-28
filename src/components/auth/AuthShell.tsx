import type { ReactNode } from "react";
import localFont from "next/font/local";
import { BrandLogo } from "@/components/ui/BrandLogo";
import type { PublicConfig } from "@/lib/app-config";

const inter = localFont({ src: "../../fonts/inter.woff2", weight: "400 600", variable: "--auth-font", display: "swap" });
const jakarta = localFont({ src: "../../fonts/plus-jakarta-sans.woff2", weight: "700 800", variable: "--auth-font-title", display: "swap" });

/** The frame shared by sign in, sign up and password reset. Its look lives in the auth theme in globals.css. */
export function AuthShell({ config, logoHeight = 50, children }: { config: PublicConfig; logoHeight?: number; children: ReactNode }) {
  const [family, ...product] = config.brandName.split(" ");
  const logo = <BrandLogo src={config.logoOnDark} alt={config.brandName} className="auth-logo" />;
  return (
    <main className={`auth-page ${inter.variable} ${jakarta.variable}`} data-watermark={family}>
      <div className="auth-wrap">
        <div className="auth-brand" style={{ "--auth-logo-height": `${logoHeight}px` } as React.CSSProperties}>
          {config.marketingUrl ? <a href={config.marketingUrl}>{logo}</a> : logo}
          {config.brandName && <span className="auth-badge">{product.join(" ") || family}</span>}
        </div>
        <div className="auth-card">{children}</div>
      </div>
    </main>
  );
}

/** The app records this agreement at sign-up and at Google sign-in, so the sentence has to stay. */
export function LegalLine({ config, lead }: { config: PublicConfig; lead: string }) {
  const links = [["Terms of Use", config.termsUrl], ["Privacy Policy", config.privacyUrl], ["Refund and Cancellation Policy", config.refundUrl]].filter(([, url]) => url);
  return (
    <div className="auth-legal">
      {lead} you agree to the Terms of Use and Privacy Policy.<br />
      {links.map(([name, url], index) => <span key={name}>{index > 0 && " · "}<a href={url} target="_blank" rel="noopener noreferrer">{name}</a></span>)}
    </div>
  );
}
