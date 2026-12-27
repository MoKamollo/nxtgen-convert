import { eq } from "drizzle-orm";
import { db } from "@/db";
import { organizations } from "@/db/schema";
import { getAppConfig } from "@/lib/app-config";
import { fetchBillingPlan, isBillingConfigured } from "@/lib/billing-client";
import { resolvePlan } from "@/lib/plan-catalog";

const REFRESH_AFTER_MS = 15 * 60_000;

/**
 * Brings a plan bought or cancelled outside this app into the workspace without
 * a new sign-in. A failed check keeps the last known plan.
 */
export async function refreshPlan(organizationId: string, options: { force?: boolean } = {}): Promise<void> {
  if (!isBillingConfigured()) return;
  const [organization] = await db.select({
    externalId: organizations.spaceTenantId,
    planKey: organizations.planKey,
    planSource: organizations.planSource,
    checkedAt: organizations.planCheckedAt,
  }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  if (!organization?.externalId || organization.planSource === "manual") return;
  if (!options.force && organization.checkedAt && Date.now() - organization.checkedAt.getTime() < REFRESH_AFTER_MS) return;

  try {
    const { spaceProductKey } = await getAppConfig();
    const name = await fetchBillingPlan(organization.externalId, spaceProductKey);
    const updates: Partial<typeof organizations.$inferInsert> = { planCheckedAt: new Date() };
    if (name) {
      const match = await resolvePlan(name);
      if (match.status === "mapped" && (match.key !== organization.planKey || organization.planSource !== "billing")) {
        updates.planKey = match.key;
        updates.planSource = "billing";
        updates.updatedAt = new Date();
      }
    }
    await db.update(organizations).set(updates).where(eq(organizations.id, organizationId));
  } catch (error) {
    console.warn("[plan-refresh] keeping the last known plan:", error instanceof Error ? error.message : error);
  }
}
