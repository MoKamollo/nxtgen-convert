import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains; preload" },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "object-src 'none'",
      "img-src 'self' data: https:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "connect-src 'self'",
      "upgrade-insecure-requests",
    ].join("; "),
  },
  {
    // Stricter rules, reported only. Move them up once the browser reports stay clean.
    key: "Content-Security-Policy-Report-Only",
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "object-src 'none'",
      "img-src 'self' data:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
    ].join("; "),
  },
];

/**
 * Only the checkout page may load Paddle, so nothing else in the app can reach
 * a payment script. Its popups (3-D Secure, PayPal) need a softer opener rule.
 */
const PADDLE: Record<string, string> = {
  "script-src": "https://cdn.paddle.com https://public.profitwell.com",
  "style-src": "https://cdn.paddle.com https://sandbox-cdn.paddle.com",
  "connect-src": "https://*.paddle.com https://*.profitwell.com",
};
const withPaddle = (policy: string) => [
  ...policy.split("; ").map((rule) => { const extra = PADDLE[rule.split(" ")[0]]; return extra ? `${rule} ${extra}` : rule; }),
  "frame-src https://buy.paddle.com https://sandbox-buy.paddle.com",
].join("; ");
const checkoutHeaders = securityHeaders.flatMap(({ key, value }) => {
  if (key.startsWith("Content-Security-Policy")) return [{ key, value: withPaddle(value) }];
  if (key === "Permissions-Policy") return [{ key, value: value.replace("payment=()", 'payment=(self "https://buy.paddle.com" "https://sandbox-buy.paddle.com")') }];
  if (key === "Cross-Origin-Opener-Policy") return [{ key, value: "same-origin-allow-popups" }];
  return [];
});

/** Loaded by customers' own websites and by email programs, so other origins must be allowed to read them. */
const EMBEDDABLE = ["/forms/:id.js", "/api/forms/:id/embed", "/api/track/open"];
const embeddableHeaders = [{ key: "Cross-Origin-Resource-Policy", value: "cross-origin" }];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async rewrites() {
    // The address in the embed code that customers paste into their website.
    return [{ source: "/forms/:id.js", destination: "/api/forms/:id/embed" }];
  },
  async headers() {
    // For the same header the last match wins.
    return [{ source: "/:path*", headers: securityHeaders }, { source: "/checkout", headers: checkoutHeaders }, ...EMBEDDABLE.map((source) => ({ source, headers: embeddableHeaders }))];
  },
};

export default nextConfig;
