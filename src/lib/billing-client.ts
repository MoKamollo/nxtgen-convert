import { createHash, createHmac, randomBytes } from "crypto";

/**
 * Signed connection to the central billing service, which owns subscriptions
 * and plans. Same protocol as the other products. A failed request answers
 * null and never throws into the app. The secret is never logged.
 */
export const BILLING_PRODUCT = "convergence";
const TIER_PREFIX = `products.${BILLING_PRODUCT}.tier.`;

/**
 * off: never asks billing. shadow: asks and logs differences, changes nothing.
 * managed: billing decides only for workspaces it has a subscription for.
 * enforce: billing decides for every workspace, and checkout is open.
 */
export type BillingMode = "off" | "shadow" | "managed" | "enforce";
type Env = Record<string, string | undefined>;

export type BillingConfig = {
  mode: BillingMode;
  baseUrl: string;
  keyId: string;
  secret: string;
  timeoutMs: number;
  paddleEnvironment: "sandbox" | "live";
  paddleClientToken: string;
};

export function billingConfig(env: Env = process.env): BillingConfig {
  const mode = env.BILLING_MODE?.trim().toLowerCase();
  const seconds = Number(env.BILLING_TIMEOUT_SECONDS?.trim() || 2);
  return {
    mode: mode === "shadow" || mode === "managed" || mode === "enforce" ? mode : "off",
    baseUrl: (env.BILLING_BASE_URL ?? "").trim().replace(/\/+$/, ""),
    keyId: (env.BILLING_KEY_ID ?? "").trim(),
    secret: (env.BILLING_KEY_SECRET ?? "").trim(),
    timeoutMs: Math.min(5, Math.max(0.5, Number.isFinite(seconds) ? seconds : 2)) * 1000,
    paddleEnvironment: env.PADDLE_ENVIRONMENT?.trim().toLowerCase() === "live" ? "live" : "sandbox",
    paddleClientToken: (env.PADDLE_CLIENT_TOKEN ?? "").trim(),
  };
}

/** Requests are never signed with a short secret or sent in clear text. */
function canConnect(config: BillingConfig): boolean {
  return config.mode !== "off" && config.baseUrl.startsWith("https://") && Boolean(config.keyId) && config.secret.length >= 32;
}

/** Paddle loads only when this is true. */
export function checkoutIsOpen(config: BillingConfig = billingConfig()): boolean {
  return config.mode === "enforce" && canConnect(config) && Boolean(config.paddleClientToken);
}

export function signBillingRequest(input: { secret: string; method: string; path: string; query: string; timestamp: string; nonce: string; body?: string }): string {
  const bodyHash = createHash("sha256").update(input.body ?? "").digest("hex");
  return createHmac("sha256", input.secret)
    .update([input.method.toUpperCase(), input.path, input.query, input.timestamp, input.nonce, bodyHash].join("\n"))
    .digest("hex");
}

/** Sorted by name, RFC 3986 encoded: the exact text the service signs. */
export function billingQuery(query: Record<string, string>): string {
  const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return Object.keys(query).sort().map((name) => `${encode(name)}=${encode(query[name])}`).join("&");
}

export type BillingResponse = { status: number; body: Record<string, unknown> };

async function billingRequest(method: "GET" | "POST", path: string, options: { query?: Record<string, string>; json?: unknown } = {}): Promise<BillingResponse | null> {
  const config = billingConfig();
  if (!canConnect(config)) return null;
  const query = billingQuery(options.query ?? {});
  const body = options.json === undefined ? "" : JSON.stringify(options.json);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  try {
    const response = await fetch(`${config.baseUrl}${path}${query ? `?${query}` : ""}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-NXB-Key": config.keyId,
        "X-NXB-Timestamp": timestamp,
        "X-NXB-Nonce": nonce,
        "X-NXB-Signature": signBillingRequest({ secret: config.secret, method, path, query, timestamp, nonce, body }),
      },
      ...(body ? { body } : {}),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    const decoded = await response.json().catch(() => null);
    return { status: response.status, body: decoded && typeof decoded === "object" && !Array.isArray(decoded) ? decoded : {} };
  } catch (error) {
    console.warn("[billing] request failed:", error instanceof Error ? error.name : "unknown error");
    return null;
  }
}

/**
 * The name billing knows a workspace by. It follows the customer's account, so
 * it stays the same whatever happens to the workspace here.
 */
export function billingWorkspace(organizationId: string, accountTenantId: string | null): { workspaceId: string; tenantId: string } {
  const tenantId = /^[a-f0-9]{32}$/.test(accountTenantId ?? "") ? accountTenantId! : "";
  return { workspaceId: tenantId ? `tenant-${tenantId}` : organizationId, tenantId };
}

/** plan is null when the workspace has no paid tier. managed means billing holds a subscription for it. */
export type BillingView = { plan: string | null; managed: boolean };

/** Null means billing did not give a usable answer, which is never the same as "no paid plan". */
export function readBillingPlan(response: BillingResponse | null, knownPlans: string[]): BillingView | null {
  if (!response) return null;
  if (response.status === 403 && response.body.error === "WORKSPACE_NOT_LINKED") return { plan: null, managed: false };
  if (response.status !== 200) return null;
  const managed = response.body.billing_managed === true;
  const top = response.body.top_tier;
  if (top === null || top === undefined || top === "") return { plan: null, managed };
  if (typeof top !== "string" || !top.startsWith(TIER_PREFIX)) return null;
  const plan = top.slice(TIER_PREFIX.length);
  return knownPlans.includes(plan) ? { plan, managed } : null;
}

export async function fetchBillingPlan(workspaceId: string, knownPlans: string[]): Promise<BillingView | null> {
  return readBillingPlan(await billingRequest("GET", "/v1/plan", { query: { workspace_id: workspaceId } }), knownPlans);
}

/**
 * What an answer does to a workspace. save is stored, use applies until the
 * next answer. Both empty means the workspace keeps the plan it has.
 */
export function decidePlan(input: { mode: BillingMode; view: BillingView | null; source: string; freePlan: string }): { save?: string; use?: string } {
  const { mode, view, source, freePlan } = input;
  if (source === "manual" || mode === "off" || mode === "shadow") return {};
  if (mode === "enforce") return view ? { save: view.plan ?? freePlan } : {};
  const managedBefore = source === "billing";
  if (!view) return managedBefore ? { use: freePlan } : {};
  if (view.managed) return { save: view.plan ?? freePlan };
  return managedBefore ? { save: freePlan } : {};
}

export type CheckoutPolicy = { revision: string; termsUrl: string; refundUrl: string };

/** The links must be the ones this app shows everywhere else. */
export function readCheckoutPolicy(response: BillingResponse | null, expected: { termsUrl: string; refundUrl: string }): CheckoutPolicy | null {
  const { revision, terms_url: termsUrl, refund_url: refundUrl } = response?.status === 200 ? response.body : {};
  if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return null;
  if (typeof termsUrl !== "string" || typeof refundUrl !== "string" || !termsUrl || !refundUrl) return null;
  return termsUrl === expected.termsUrl && refundUrl === expected.refundUrl ? { revision, termsUrl, refundUrl } : null;
}

export async function fetchCheckoutPolicy(expected: { termsUrl: string; refundUrl: string }): Promise<CheckoutPolicy | null> {
  return readCheckoutPolicy(await billingRequest("GET", "/v1/checkout-policy"), expected);
}

export type CheckoutSession = { priceId: string; customData: Record<string, unknown> };

/** Reads a started checkout and refuses one whose price is not the price the buyer was shown. */
export function readCheckoutSession(response: BillingResponse | null, expected: { period: "monthly" | "annual"; amountCents: number; currency: string; environment: string; listPriceId?: string }): CheckoutSession | { error: string } {
  if (!response) return { error: "BILLING_UNAVAILABLE" };
  const { body } = response;
  if (response.status !== 201) return { error: typeof body.error === "string" ? body.error : "CHECKOUT_FAILED" };
  if (body.billing_period !== expected.period || body.currency !== expected.currency || body.amount_minor_units !== expected.amountCents) return { error: "OFFER_PRICE_MISMATCH" };
  if (body.environment !== expected.environment) return { error: "ENVIRONMENT_MISMATCH" };
  if (typeof body.provider_price_id !== "string" || !body.provider_price_id) return { error: "CHECKOUT_FAILED" };
  // When the price list names the Paddle price, it must be this one.
  if (expected.listPriceId && body.provider_price_id !== expected.listPriceId) return { error: "OFFER_PRICE_MISMATCH" };
  const customData = body.custom_data && typeof body.custom_data === "object" ? body.custom_data as Record<string, unknown> : {};
  return { priceId: body.provider_price_id, customData };
}

export async function startCheckout(input: {
  workspaceId: string; tenantId: string; userId: string; planKey: string; revision: string;
  period: "monthly" | "annual"; amountCents: number; currency: string; listPriceId?: string;
}): Promise<CheckoutSession | { error: string }> {
  const response = await billingRequest("POST", "/v1/checkout-sessions", { json: {
    policy_acceptance: {
      accepted: true,
      revision: input.revision,
      // A fingerprint, so billing never needs the person's email address for this.
      actor_id: createHash("sha256").update(`${BILLING_PRODUCT}:${input.userId}`).digest("hex"),
    },
    billing_period: input.period,
    workspace_id: input.workspaceId,
    tier_key: `${TIER_PREFIX}${input.planKey}`,
    tenant_id: input.tenantId,
  } });
  return readCheckoutSession(response, { period: input.period, amountCents: input.amountCents, currency: input.currency, environment: billingConfig().paddleEnvironment, listPriceId: input.listPriceId });
}

const CHECKOUT_MESSAGES: Record<string, string> = {
  CHECKOUT_CLOSED: "Online checkout is not open yet. Contact us to upgrade.",
  OFFER_INACTIVE: "This plan is not on sale online yet. Contact us and we will set it up for you.",
  WORKSPACE_LINK_CONFLICT: "This workspace is linked to a different billing account. Contact us and we will fix it.",
  WORKSPACE_NOT_LINKED: "This workspace is not linked to a billing account yet. Contact us and we will set it up.",
  POLICY_ACCEPTANCE_REQUIRED: "Please accept the Terms of Use and the Refund and Cancellation Policy first.",
  ALREADY_SUBSCRIBED: "This workspace already has a paid plan. Contact us to change it, so you are never charged twice.",
  PRICES_UNAVAILABLE: "Prices are not available right now, so checkout is off. Nothing was charged. Please try again shortly.",
  OFFER_PRICE_MISMATCH: "The price at checkout does not match the price shown here, so we stopped. Nothing was charged. Contact us.",
};

export function checkoutMessage(code: string): string {
  return CHECKOUT_MESSAGES[code] ?? "Checkout is not available right now. Nothing was charged. Please try again shortly.";
}
