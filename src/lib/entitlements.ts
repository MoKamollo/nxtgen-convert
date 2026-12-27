import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, organizationInvitations, organizationMemberships, organizations, usageCounters } from "@/db/schema";
import { getPlanCatalog } from "@/lib/plan-catalog";
import { FEATURE_LABELS, featureError, limitError, planLimits, type LimitMetric, type PlanLimits, type PlanRow } from "@/lib/plan-rules";

export type Entitlements = {
  planKey: string | null;
  planName: string;
  contactSales: boolean;
  limits: PlanLimits;
  features: string[];
  plans: PlanRow[];
};

const NO_LIMITS: PlanLimits = { contacts: null, seats: null, ai_requests: null, email_sends: null, workflow_messages: null };

export async function getEntitlements(organizationId: string): Promise<Entitlements> {
  const [{ plans }, [organization]] = await Promise.all([
    getPlanCatalog(),
    db.select({ planKey: organizations.planKey, overrides: organizations.planOverrides, legacyFeatures: organizations.legacyFeatures })
      .from(organizations).where(eq(organizations.id, organizationId)).limit(1),
  ]);
  if (!organization) throw new Error("Organization not found");
  const allFeatures = Object.keys(FEATURE_LABELS);
  const plan = plans.find((row) => row.key === organization.planKey);
  if (!plan) return { planKey: null, planName: "Legacy", contactSales: false, limits: NO_LIMITS, features: allFeatures, plans };
  return {
    planKey: plan.key,
    planName: plan.name,
    contactSales: plan.contactSales,
    limits: planLimits(plan, organization.overrides),
    features: organization.legacyFeatures ? allFeatures : plan.features,
    plans,
  };
}

export async function assertFeature(organizationId: string, feature: string): Promise<void> {
  const entitlements = await getEntitlements(organizationId);
  if (!entitlements.features.includes(feature)) throw featureError(entitlements.plans, feature);
}

export async function countContacts(organizationId: string): Promise<number> {
  const [row] = await db.select({ total: sql<number>`count(*)::int` }).from(contacts)
    .where(and(eq(contacts.organizationId, organizationId), isNull(contacts.archivedAt)));
  return Number(row?.total ?? 0);
}

export async function countSeats(organizationId: string): Promise<{ members: number; pending: number }> {
  const [[members], [pending]] = await Promise.all([
    db.select({ total: sql<number>`count(*)::int` }).from(organizationMemberships)
      .where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.status, "active"))),
    db.select({ total: sql<number>`count(*)::int` }).from(organizationInvitations)
      .where(and(eq(organizationInvitations.organizationId, organizationId), eq(organizationInvitations.status, "pending"), gt(organizationInvitations.expiresAt, new Date()))),
  ]);
  return { members: Number(members?.total ?? 0), pending: Number(pending?.total ?? 0) };
}

function assertWithin(entitlements: Entitlements, metric: LimitMetric, used: number, adding: number): void {
  const limit = entitlements.limits[metric];
  if (limit === null || used + adding <= limit) return;
  throw limitError({ plans: entitlements.plans, planKey: entitlements.planKey, planName: entitlements.planName, metric, limit, used, adding });
}

export async function assertContactCapacity(organizationId: string, adding = 1): Promise<void> {
  const entitlements = await getEntitlements(organizationId);
  if (entitlements.limits.contacts === null) return;
  assertWithin(entitlements, "contacts", await countContacts(organizationId), adding);
}

/** An invitation holds a seat until it is accepted, revoked or expired. */
export async function assertSeatCapacity(organizationId: string, options: { includePending: boolean }): Promise<void> {
  const entitlements = await getEntitlements(organizationId);
  if (entitlements.limits.seats === null) return;
  const seats = await countSeats(organizationId);
  assertWithin(entitlements, "seats", seats.members + (options.includePending ? seats.pending : 0), 1);
}

export type MeteredMetric = "email_sends" | "workflow_messages" | "ai_requests";

export function currentPeriod(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export async function getMonthlyUsage(organizationId: string): Promise<Record<MeteredMetric, number>> {
  const rows = await db.select({ metric: usageCounters.metric, used: usageCounters.used }).from(usageCounters)
    .where(and(eq(usageCounters.organizationId, organizationId), eq(usageCounters.period, currentPeriod())));
  const used = new Map(rows.map((row) => [row.metric, row.used]));
  return { email_sends: used.get("email_sends") ?? 0, workflow_messages: used.get("workflow_messages") ?? 0, ai_requests: used.get("ai_requests") ?? 0 };
}

/**
 * Takes allowance before the work starts. The single statement checks and adds
 * at once, so two requests cannot both take the last unit.
 */
export async function reserveUsage(organizationId: string, metric: MeteredMetric, amount = 1): Promise<{ release: (count?: number) => Promise<void> }> {
  if (amount <= 0) return { release: async () => {} };
  const entitlements = await getEntitlements(organizationId);
  const limit = entitlements.limits[metric];
  const period = currentPeriod();
  const fits = limit === null || amount <= limit;
  const result = fits ? await db.execute<{ used: number }>(sql`
    INSERT INTO usage_counters (organization_id, period, metric, used)
    VALUES (${organizationId}, ${period}, ${metric}, ${amount})
    ON CONFLICT (organization_id, period, metric) DO UPDATE
      SET used = usage_counters.used + excluded.used, updated_at = now()
      WHERE ${limit}::int IS NULL OR usage_counters.used + excluded.used <= ${limit}::int
    RETURNING used`) : null;
  if (!result?.rows.length) {
    const used = (await getMonthlyUsage(organizationId))[metric];
    throw limitError({ plans: entitlements.plans, planKey: entitlements.planKey, planName: entitlements.planName, metric, limit: limit!, used, adding: amount });
  }
  return {
    release: async (count = amount) => {
      if (count <= 0) return;
      await db.update(usageCounters).set({ used: sql`GREATEST(0, ${usageCounters.used} - ${Math.min(count, amount)})`, updatedAt: new Date() })
        .where(and(eq(usageCounters.organizationId, organizationId), eq(usageCounters.period, period), eq(usageCounters.metric, metric)));
    },
  };
}
