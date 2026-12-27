import { pool } from "@/db";

/**
 * Deployment settings. An environment variable wins, then the app_settings
 * table, then an empty value. Nothing here may name a real site or address.
 */
const SETTINGS = {
  brandName: ["brand_name", "BRAND_NAME"],
  appUrl: ["app_url", "NEXT_PUBLIC_APP_URL"],
  marketingUrl: ["marketing_url", "MARKETING_URL"],
  contactUrl: ["contact_url", "CONTACT_URL"],
  supportEmail: ["support_email", "SUPPORT_EMAIL"],
  unsubscribeEmail: ["unsubscribe_email", "UNSUBSCRIBE_EMAIL"],
  termsUrl: ["terms_url", "TERMS_URL"],
  privacyUrl: ["privacy_url", "PRIVACY_URL"],
  refundUrl: ["refund_url", "REFUND_URL"],
  refundDays: ["refund_days", "REFUND_DAYS"],
  termsVersion: ["terms_version", "TERMS_VERSION"],
  commandCenterUrl: ["command_center_url", "COMMAND_CENTER_URL"],
  brainUrl: ["brain_url", "BRAIN_URL"],
  defaultSender: ["default_sender", "EMAIL_FROM"],
  spaceBaseUrl: ["space_base_url", "SPACE_BASE_URL"],
  spaceLoginPath: ["space_login_path", "SPACE_LOGIN_PATH"],
  spaceRegisterPath: ["space_register_path", "SPACE_REGISTER_PATH"],
  spaceForgotPasswordPath: ["space_forgot_password_path", "SPACE_FORGOT_PASSWORD_PATH"],
  spaceResendVerificationPath: ["space_resend_verification_path", "SPACE_RESEND_VERIFICATION_PATH"],
  spaceGoogleOauthPath: ["space_google_oauth_path", "SPACE_GOOGLE_OAUTH_PATH"],
  spaceVerifyTokenPath: ["space_verify_token_path", "SPACE_VERIFY_TOKEN_PATH"],
  spaceProductKey: ["space_product_key", "SPACE_PRODUCT_KEY"],
  spaceUnpaidPlan: ["space_unpaid_plan", "SPACE_UNPAID_PLAN"],
  spaceBillingUrl: ["space_billing_url", "SPACE_BILLING_URL"],
  spaceSecurityUrl: ["space_security_url", "SPACE_SECURITY_URL"],
  logoOnDark: ["logo_on_dark", "LOGO_ON_DARK"],
  logoOnLight: ["logo_on_light", "LOGO_ON_LIGHT"],
  authBackground: ["auth_background", "AUTH_BACKGROUND"],
} as const;

export type AppConfig = Record<keyof typeof SETTINGS, string>;

const CACHE_MS = 60_000;
let cached: { values: Map<string, string>; expires: number } | null = null;

async function loadRows(): Promise<Map<string, string>> {
  if (cached && cached.expires > Date.now()) return cached.values;
  try {
    const result = await pool.query<{ key: string; value: string }>("SELECT key, value FROM app_settings");
    cached = { values: new Map(result.rows.map((row) => [row.key, row.value])), expires: Date.now() + CACHE_MS };
  } catch (error) {
    console.error("[app-config] settings table unavailable:", error instanceof Error ? error.message : error);
    return cached?.values ?? new Map();
  }
  return cached.values;
}

export async function getAppConfig(): Promise<AppConfig> {
  const rows = await loadRows();
  const entries = Object.entries(SETTINGS).map(([name, [key, variable]]) => {
    const value = process.env[variable]?.trim() || rows.get(key)?.trim() || "";
    return [name, name === "appUrl" || name === "spaceBaseUrl" ? value.replace(/\/+$/, "") : value];
  });
  return Object.fromEntries(entries) as AppConfig;
}

type SpaceEndpoint = "login" | "register" | "forgotPassword" | "resendVerification" | "googleOauth" | "verifyToken";

/** Older deployments set one full URL per endpoint, so those still win. */
const SPACE_ENDPOINTS: Record<SpaceEndpoint, [variable: string, path: keyof AppConfig]> = {
  login: ["SPACE_LOGIN_URL", "spaceLoginPath"],
  register: ["SPACE_REGISTER_URL", "spaceRegisterPath"],
  forgotPassword: ["SPACE_FORGOT_PASSWORD_URL", "spaceForgotPasswordPath"],
  resendVerification: ["SPACE_RESEND_VERIFICATION_URL", "spaceResendVerificationPath"],
  googleOauth: ["SPACE_GOOGLE_OAUTH_URL", "spaceGoogleOauthPath"],
  verifyToken: ["SPACE_VERIFY_TOKEN_URL", "spaceVerifyTokenPath"],
};

export async function spaceUrl(endpoint: SpaceEndpoint): Promise<string> {
  const [variable, path] = SPACE_ENDPOINTS[endpoint];
  const full = process.env[variable]?.trim();
  if (full) return full;
  const config = await getAppConfig();
  if (!config.spaceBaseUrl || !config[path]) throw new Error(`Account service endpoint is not configured: ${endpoint}`);
  return new URL(config[path], `${config.spaceBaseUrl}/`).toString();
}

/** What the browser may see. */
export type PublicConfig = Pick<AppConfig,
  "brandName" | "marketingUrl" | "contactUrl" | "supportEmail" | "termsUrl" | "privacyUrl" | "refundUrl" | "refundDays" | "commandCenterUrl" | "logoOnDark" | "logoOnLight" | "authBackground">
  & { securityUrl: string; billingPortalUrl: string };

export async function getPublicConfig(): Promise<PublicConfig> {
  const config = await getAppConfig();
  return {
    brandName: config.brandName,
    marketingUrl: config.marketingUrl,
    contactUrl: config.contactUrl,
    supportEmail: config.supportEmail,
    termsUrl: config.termsUrl,
    privacyUrl: config.privacyUrl,
    refundUrl: config.refundUrl,
    refundDays: config.refundDays,
    commandCenterUrl: config.commandCenterUrl,
    logoOnDark: config.logoOnDark,
    logoOnLight: config.logoOnLight,
    authBackground: config.authBackground,
    securityUrl: config.spaceSecurityUrl,
    billingPortalUrl: config.spaceBillingUrl,
  };
}
