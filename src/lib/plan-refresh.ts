import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import { billingConfig, billingWorkspace, decidePlan, fetchBillingPlan, type BillingView } from "@/lib/billing-client";
import { getPlanCatalog } from "@/lib/plan-catalog";
import { lowestPlanKey } from "@/lib/plan-rules";

const CACHE_MS = { managed: 30_000, enforce: 60_000 };
const FORCED_CACHE_MS = 3_000;
const RETRY_MS = 30_000;
/** Workspaces whose last check failed, so an outage does not slow down every request. */
const retryAt = new Map<string, number>();

async function askBilling(organizationId: string, accountTenantId: string | null): Promise<BillingView | null> {
  const { plans } = await getPlanCatalog();
  return fetchBillingPlan(billingWorkspace(organizationId, accountTenantId).workspaceId, plans.map((plan) => plan.key));
}

/**
 * Brings the plan from the billing service into the workspace. Every plan check
 * calls this, and billing is asked at most once per cache window. Returns a plan
 * only when it must be used in place of the stored one.
 */
export async function refreshPlan(organizationId: string, options: { force?: boolean } = {}): Promise<string | null> {
  const { mode } = billingConfig();
  if (mode !== "managed" && mode !== "enforce") return null;
  const [organization] = await db.select({
    accountTenantId: organizations.spaceTenantId,
    planKey: organizations.planKey,
    planSource: organizations.planSource,
    checkedAt: organizations.planCheckedAt,
  }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  // A plan set by hand, such as an Enterprise contract, outranks billing.
  if (!organization || organization.planSource === "manual") return null;

  const { plans } = await getPlanCatalog();
  const decide = (view: BillingView | null) => decidePlan({ mode, view, source: organization.planSource, freePlan: lowestPlanKey(plans) });
  const waiting = (retryAt.get(organizationId) ?? 0) > Date.now();
  if (waiting && !options.force) return decide(null).use ?? null;
  const age = organization.checkedAt ? Date.now() - organization.checkedAt.getTime() : Infinity;
  if (!waiting && age < (options.force ? FORCED_CACHE_MS : CACHE_MS[mode])) return null;

  const view = await askBilling(organizationId, organization.accountTenantId);
  if (!view) {
    retryAt.set(organizationId, Date.now() + RETRY_MS);
    return decide(null).use ?? null;
  }
  retryAt.delete(organizationId);
  const { save } = decide(view);
  const changed = save && (save !== organization.planKey || organization.planSource !== "billing");
  await db.update(organizations)
    .set({ planCheckedAt: new Date(), ...(changed ? { planKey: save, planSource: "billing", updatedAt: new Date() } : {}) })
    .where(and(eq(organizations.id, organizationId), ne(organizations.planSource, "manual")));
  return null;
}

/** Shadow mode: writes down where billing disagrees with this app. It never changes a plan. */
export async function comparePlanInShadow(organizationId: string): Promise<void> {
  if (billingConfig().mode !== "shadow") return;
  try {
    const [organization] = await db.select({ accountTenantId: organizations.spaceTenantId, planKey: organizations.planKey, checkedAt: organizations.planCheckedAt })
      .from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    if (!organization || (organization.checkedAt && Date.now() - organization.checkedAt.getTime() < CACHE_MS.enforce)) return;
    const view = await askBilling(organizationId, organization.accountTenantId);
    await db.update(organizations).set({ planCheckedAt: new Date() }).where(eq(organizations.id, organizationId));
    const billed = view ? view.plan ?? lowestPlanKey((await getPlanCatalog()).plans) : null;
    const outcome = billed === null ? "billing_unavailable" : billed === organization.planKey ? "match" : "mismatch";
    console.info("[billing shadow]", JSON.stringify({ workspace: organizationId, app: organization.planKey, billing: billed, outcome }));
  } catch (error) {
    console.warn("[billing shadow] comparison failed:", error instanceof Error ? error.message : error);
  }
}
