// Pure plan logic. No prices, limits or plan names live here: they come from the plans table.

export type LimitMetric = "contacts" | "seats" | "ai_requests" | "email_sends" | "workflow_messages";

export type PlanRow = {
  key: string;
  name: string;
  sortOrder: number;
  currency: string;
  monthlyPriceCents: number | null;
  yearlyPriceCents: number | null;
  contactSales: boolean;
  isActive: boolean;
  contactLimit: number | null;
  seatLimit: number | null;
  aiRequestLimit: number | null;
  emailSendLimit: number | null;
  workflowMessageLimit: number | null;
  features: string[];
};

export type PlanLimits = Record<LimitMetric, number | null>;

export const FEATURE_LABELS: Record<string, string> = {
  ai_revenue_assistance: "AI revenue assistance",
  crm_pipeline: "CRM and pipeline",
  consent_timeline: "Consent and timeline governance",
  email_campaigns: "Email campaigns and broadcasts",
  analytics: "Analytics",
  ai_workflow_drafting: "AI workflow drafting",
  commerce: "Commerce and subscription visibility",
  customer_success: "Customer success",
  developer_api: "Developer API and webhooks",
  journey_orchestration: "Journey orchestration",
  segmentation: "Segmentation",
  support_nps: "Support and NPS",
  loyalty: "Loyalty, referral and fraud controls",
  personalization: "Personalization",
  governance: "Security, tenancy, audit and release governance",
};

const METRIC_LABELS: Record<LimitMetric, string> = {
  contacts: "contacts",
  seats: "team seats",
  ai_requests: "AI requests a month",
  email_sends: "emails a month",
  workflow_messages: "workflow emails a month",
};

// First match wins, so longer prefixes come before the shorter ones they extend.
const API_FEATURES: Array<[prefix: string, feature: string]> = [
  ["/api/workflows/ai-generate", "ai_workflow_drafting"],
  ["/api/public/v1/personalization", "personalization"],
  ["/api/public/v1", "developer_api"],
  ["/api/api-keys", "developer_api"],
  ["/api/webhooks", "developer_api"],
  ["/api/products", "commerce"],
  ["/api/orders", "commerce"],
  ["/api/subscriptions", "commerce"],
  ["/api/customer-success", "customer_success"],
  ["/api/segments", "segmentation"],
  ["/api/tickets", "support_nps"],
  ["/api/kb-articles", "support_nps"],
  ["/api/nps", "support_nps"],
  ["/api/loyalty", "loyalty"],
  ["/api/personalization", "personalization"],
  ["/api/operations", "governance"],
  ["/api/audit", "governance"],
];

const PAGE_FEATURES: Array<[prefix: string, feature: string]> = [
  ["/commerce/products", "commerce"],
  ["/commerce/orders", "commerce"],
  ["/commerce/subscriptions", "commerce"],
  ["/customer-success", "customer_success"],
  ["/support", "support_nps"],
  ["/loyalty", "loyalty"],
  ["/operations", "governance"],
];

function featureFor(rules: Array<[string, string]>, pathname: string): string | null {
  return rules.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))?.[1] ?? null;
}

/** Turning a key or webhook off must work on every plan, so deletes stay open. */
export function apiFeature(pathname: string, method: string): string | null {
  const feature = featureFor(API_FEATURES, pathname);
  return feature === "developer_api" && method.toUpperCase() === "DELETE" ? null : feature;
}

export function pageFeature(pathname: string): string | null {
  return featureFor(PAGE_FEATURES, pathname);
}

/** The personalization screen also holds segments, so either feature opens it. */
export function pageUnlocked(pathname: string, features: string[]): boolean {
  if (pathname === "/personalization" || pathname.startsWith("/personalization/")) {
    return features.includes("segmentation") || features.includes("personalization");
  }
  const feature = pageFeature(pathname);
  return !feature || features.includes(feature);
}

const JOURNEY_STEPS = new Set(["condition", "experiment", "goal"]);
export function needsJourneyOrchestration(steps: Array<{ type: string }>): boolean {
  return steps.some((step) => JOURNEY_STEPS.has(step.type));
}

export function planLimits(plan: PlanRow, overrides: unknown): PlanLimits {
  const custom = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides as Record<string, unknown> : {};
  const pick = (key: string, base: number | null) => {
    const value = custom[key];
    return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : base;
  };
  return {
    contacts: pick("contact_limit", plan.contactLimit),
    seats: pick("seat_limit", plan.seatLimit),
    ai_requests: pick("ai_request_limit", plan.aiRequestLimit),
    email_sends: pick("email_send_limit", plan.emailSendLimit),
    workflow_messages: pick("workflow_message_limit", plan.workflowMessageLimit),
  };
}

export function sortPlans<T extends { sortOrder: number }>(plans: T[]): T[] {
  return [...plans].sort((left, right) => left.sortOrder - right.sortOrder);
}

export type PlanMatch =
  | { status: "mapped"; key: string }
  /** A known old name the owner has not mapped yet. */
  | { status: "pending" }
  /** Not a known name. The key is the lowest plan. */
  | { status: "unknown"; key: string };

export function matchPlan(raw: unknown, aliases: Map<string, string | null>, plans: PlanRow[]): PlanMatch {
  const name = String(raw ?? "").trim().toLowerCase();
  if (aliases.has(name)) {
    const key = aliases.get(name);
    return key ? { status: "mapped", key } : { status: "pending" };
  }
  const lowest = sortPlans(plans.filter((plan) => plan.isActive))[0];
  if (!lowest) throw new Error("The plan catalog is empty");
  return { status: "unknown", key: lowest.key };
}

/** The next plan up that fits the need, or null when none does. */
export function planForLimit(plans: PlanRow[], currentKey: string | null, metric: LimitMetric, needed: number): PlanRow | null {
  const current = plans.find((plan) => plan.key === currentKey);
  return sortPlans(plans).find((plan) => {
    if (!plan.isActive || (current && plan.sortOrder <= current.sortOrder)) return false;
    const limit = planLimits(plan, null)[metric];
    return limit === null || limit >= needed;
  }) ?? null;
}

export function planForFeature(plans: PlanRow[], feature: string): PlanRow | null {
  return sortPlans(plans).find((plan) => plan.isActive && plan.features.includes(feature)) ?? null;
}

export class PlanLimitError extends Error {
  readonly status = 402;
  readonly details: { code: "plan_limit" | "feature_locked"; metric?: LimitMetric; feature?: string; limit?: number; used?: number; upgradePlan: { key: string; name: string; contactSales: boolean } | null };
  constructor(message: string, details: PlanLimitError["details"]) {
    super(message);
    this.name = "PlanLimitError";
    this.details = details;
  }
}

function upgradeRef(plan: PlanRow | null) {
  return plan ? { key: plan.key, name: plan.name, contactSales: plan.contactSales } : null;
}

export function limitError(input: { plans: PlanRow[]; planKey: string | null; planName: string; metric: LimitMetric; limit: number; used: number; adding: number }): PlanLimitError {
  const { metric, limit, used, adding } = input;
  const upgrade = planForLimit(input.plans, input.planKey, metric, used + adding);
  const left = Math.max(0, limit - used);
  const next = upgrade
    ? upgrade.contactSales ? "Contact sales for a custom limit." : `Upgrade to ${upgrade.name} for more.`
    : "Contact sales for a custom limit.";
  const message = `Your ${input.planName} plan includes ${limit.toLocaleString("en-US")} ${METRIC_LABELS[metric]}. You have used ${used.toLocaleString("en-US")}, so ${left.toLocaleString("en-US")} are left and this needs ${adding.toLocaleString("en-US")}. ${next}`;
  return new PlanLimitError(message, { code: "plan_limit", metric, limit, used, upgradePlan: upgradeRef(upgrade) });
}

export function featureError(plans: PlanRow[], feature: string): PlanLimitError {
  const upgrade = planForFeature(plans, feature);
  const label = FEATURE_LABELS[feature] ?? "This feature";
  const message = upgrade ? `${label} is included from the ${upgrade.name} plan. Upgrade to use it.` : `${label} is not included in your plan. Contact sales to add it.`;
  return new PlanLimitError(message, { code: "feature_locked", feature, upgradePlan: upgradeRef(upgrade) });
}

export type PublicPlan = {
  key: string;
  name: string;
  currency: string;
  contactSales: boolean;
  monthlyPrice: number | null;
  yearlyPrice: number | null;
  yearlyPricePerMonth: number | null;
  yearlySavingPercent: number | null;
  contactLimit: number | null;
  seatLimit: number | null;
};

/** Safe to publish. A Contact Sales plan never carries a price or a limit. */
export function toPublicPlan(plan: PlanRow): PublicPlan {
  const hidden = plan.contactSales || plan.monthlyPriceCents === null || plan.yearlyPriceCents === null;
  return {
    key: plan.key,
    name: plan.name,
    currency: plan.currency,
    contactSales: plan.contactSales,
    monthlyPrice: hidden ? null : plan.monthlyPriceCents! / 100,
    yearlyPrice: hidden ? null : plan.yearlyPriceCents! / 100,
    yearlyPricePerMonth: hidden ? null : Math.round(plan.yearlyPriceCents! / 12) / 100,
    yearlySavingPercent: hidden || !plan.monthlyPriceCents ? null : Math.round((1 - plan.yearlyPriceCents! / (plan.monthlyPriceCents * 12)) * 100),
    contactLimit: hidden ? null : plan.contactLimit,
    seatLimit: hidden ? null : plan.seatLimit,
  };
}

export type BillingPeriod = "monthly" | "yearly";
export function normalizeBillingPeriod(value: unknown): BillingPeriod | null {
  const period = String(value ?? "").trim().toLowerCase();
  if (period === "monthly") return "monthly";
  return period === "yearly" || period === "annual" ? "yearly" : null;
}
