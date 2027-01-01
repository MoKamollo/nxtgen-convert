import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { billingConfig, billingWorkspace, checkoutIsOpen, checkoutMessage, fetchCheckoutPolicy, startCheckout } from "@/lib/billing-client";
import { canBuyOnline, getEntitlements } from "@/lib/entitlements";
import { getPricedCatalog } from "@/lib/plan-catalog";
import { refreshPlan } from "@/lib/plan-refresh";
import { normalizeBillingPeriod, type BillingPeriod, type PricedPlan } from "@/lib/plan-rules";

const refuse = (code: string, status = 409) => NextResponse.json({ error: checkoutMessage(code), code }, { status });

/** The plan the buyer asked for, or the reason this workspace cannot buy it here. */
async function readOrder(organizationId: string, planKey: unknown, billingPeriod: unknown): Promise<{ plan: PricedPlan; period: BillingPeriod; amountCents: number; listPriceId: string } | NextResponse> {
  if (!checkoutIsOpen()) return refuse("CHECKOUT_CLOSED");
  await refreshPlan(organizationId, { force: true });
  const [entitlements, { plans, prices }] = await Promise.all([getEntitlements(organizationId), getPricedCatalog()]);
  if (!prices) return refuse("PRICES_UNAVAILABLE", 503);
  const period = normalizeBillingPeriod(billingPeriod);
  const plan = plans.find((row) => row.key === planKey && row.isActive && !row.contactSales);
  const amountCents = period === "yearly" ? plan?.yearlyPriceCents : plan?.monthlyPriceCents;
  if (!plan || !period || !amountCents) return NextResponse.json({ error: "Choose a paid plan and monthly or yearly billing.", code: "INVALID_PLAN" }, { status: 422 });
  if (!canBuyOnline(entitlements)) return refuse("ALREADY_SUBSCRIBED");
  return { plan, period, amountCents, listPriceId: prices.get(plan.key)?.paddle[billingConfig().paddleEnvironment][period] ?? "" };
}

async function readPolicy() {
  const { termsUrl, refundUrl } = await getAppConfig();
  return fetchCheckoutPolicy({ termsUrl, refundUrl });
}

async function GETHandler(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const order = await readOrder(request.headers.get("x-tenant-id")!, params.get("plan"), params.get("billing_period") ?? "monthly");
  if (order instanceof NextResponse) return order;
  const policy = await readPolicy();
  if (!policy) return refuse("CHECKOUT_POLICY_UNAVAILABLE", 503);
  return NextResponse.json({ data: { plan: { key: order.plan.key, name: order.plan.name, currency: order.plan.currency, price: order.amountCents / 100 }, period: order.period, policy } });
}

async function POSTHandler(request: NextRequest) {
  const organizationId = request.headers.get("x-tenant-id")!;
  const body = await request.json().catch(() => null) as { plan?: unknown; billingPeriod?: unknown; acceptedPolicies?: unknown; policyRevision?: unknown } | null;
  const order = await readOrder(organizationId, body?.plan, body?.billingPeriod);
  if (order instanceof NextResponse) return order;
  const policy = await readPolicy();
  if (!policy) return refuse("CHECKOUT_POLICY_UNAVAILABLE", 503);
  // The buyer must have accepted the version that is in force now.
  if (body?.acceptedPolicies !== true || body.policyRevision !== policy.revision) return refuse("POLICY_ACCEPTANCE_REQUIRED", 422);

  const [organization] = await db.select({ accountTenantId: organizations.spaceTenantId }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  const session = await startCheckout({
    ...billingWorkspace(organizationId, organization?.accountTenantId ?? null),
    userId: request.headers.get("x-user-id")!,
    planKey: order.plan.key,
    revision: policy.revision,
    period: order.period === "yearly" ? "annual" : "monthly",
    amountCents: order.amountCents,
    currency: order.plan.currency,
    listPriceId: order.listPriceId,
  });
  if ("error" in session) {
    console.warn("[billing.checkout] not started:", session.error);
    return refuse(session.error, session.error === "BILLING_UNAVAILABLE" ? 503 : 409);
  }
  const { paddleEnvironment, paddleClientToken } = billingConfig();
  return NextResponse.json({ data: { ...session, environment: paddleEnvironment, clientToken: paddleClientToken } }, { status: 201 });
}

export const GET = withApiGuard(GETHandler);
export const POST = withApiGuard(POSTHandler);
