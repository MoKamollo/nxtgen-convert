import { and, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { contacts, organizationInvitations, organizationMemberships, organizations, planTrials, usageCounters, workflows } from "@/db/schema";
import { getPlanCatalog } from "@/lib/plan-catalog";
import { refreshPlan } from "@/lib/plan-refresh";
import { aiPlanCode, type AiCaller } from "@/lib/ai";
import { FEATURE_LABELS, featureError, limitError, lowestPlanKey, planLimits, planOnTrial, trialIsActive, type LimitMetric, type PlanLimits, type PlanRow, type Trial } from "@/lib/plan-rules";

export type Entitlements = {
  /** The plan that applies now: the tried plan while a trial runs. */
  planKey: string | null;
  /** The plan the workspace is really on. */
  basePlanKey: string | null;
  /** The running trial, if any. */
  trial: Trial | null;
  plan: PlanRow | null;
  planName: string;
  /** "billing" when the billing service set the plan, "manual" when the owner did. */
  planSource: string;
  contactSales: boolean;
  limits: PlanLimits;
  features: string[];
  plans: PlanRow[];
};

const NO_LIMITS: PlanLimits = { contacts: null, seats: null, email_sends: null, daily_emails: null, workflows: null };

export async function getEntitlements(organizationId: string): Promise<Entitlements> {
  const planInUse = await refreshPlan(organizationId);
  const [{ plans }, [organization], [latestTrial]] = await Promise.all([
    getPlanCatalog(),
    db.select({ planKey: organizations.planKey, planSource: organizations.planSource, overrides: organizations.planOverrides, legacyFeatures: organizations.legacyFeatures })
      .from(organizations).where(eq(organizations.id, organizationId)).limit(1),
    db.select({ planKey: planTrials.planKey, basePlanKey: planTrials.basePlanKey, startedAt: planTrials.startedAt, endsAt: planTrials.endsAt })
      .from(planTrials).where(eq(planTrials.organizationId, organizationId)).limit(1),
  ]);
  if (!organization) throw new Error("Organization not found");
  const allFeatures = Object.keys(FEATURE_LABELS);
  const base = plans.find((row) => row.key === (planInUse ?? organization.planKey));
  if (!base) return { planKey: null, basePlanKey: null, trial: null, plan: null, planName: "Legacy", planSource: organization.planSource, contactSales: false, limits: NO_LIMITS, features: allFeatures, plans };
  const tried = organization.planSource !== "manual" && trialIsActive(latestTrial, base.key) ? plans.find((row) => row.key === latestTrial.planKey) : undefined;
  const plan = tried ? planOnTrial(tried, base) : base;
  return {
    planKey: plan.key,
    basePlanKey: base.key,
    trial: tried ? latestTrial : null,
    plan,
    planName: tried ? `${plan.name} trial` : plan.name,
    planSource: organization.planSource,
    contactSales: plan.contactSales,
    limits: planLimits(plan, organization.overrides),
    features: organization.legacyFeatures ? allFeatures : plan.features,
    plans,
  };
}

/** A workspace that already pays, or whose plan the owner set, never starts a second subscription. */
export function canBuyOnline({ basePlanKey, planSource, plans }: Pick<Entitlements, "basePlanKey" | "planSource" | "plans">): boolean {
  return planSource !== "manual" && basePlanKey !== null && basePlanKey === lowestPlanKey(plans);
}

/** Who asks the AI service, and under which plan. The service counts and applies the limit. */
export function aiCaller(organizationId: string, { planKey, trial }: Pick<Entitlements, "planKey" | "trial">): AiCaller {
  return { workspace: organizationId, plan: aiPlanCode(organizationId, { planKey, onTrial: trial !== null }) };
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
  throw limitError({ plans: entitlements.plans, planKey: entitlements.basePlanKey, planName: entitlements.planName, metric, limit, used, adding });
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

/** Archived workflows do not count. */
export async function countWorkflows(organizationId: string): Promise<number> {
  const [row] = await db.select({ total: sql<number>`count(*)::int` }).from(workflows)
    .where(and(eq(workflows.organizationId, organizationId), or(isNull(workflows.status), ne(workflows.status, "archived"))));
  return Number(row?.total ?? 0);
}

export async function assertWorkflowCapacity(organizationId: string): Promise<void> {
  const entitlements = await getEntitlements(organizationId);
  if (entitlements.limits.workflows === null) return;
  assertWithin(entitlements, "workflows", await countWorkflows(organizationId), 1);
}

export type MeteredMetric = "email_sends" | "daily_emails";

/** Months and days are counted in UTC. */
export function currentPeriod(metric: MeteredMetric = "email_sends", now = new Date()): string {
  return now.toISOString().slice(0, metric === "daily_emails" ? 10 : 7);
}

export async function getMonthlyUsage(organizationId: string): Promise<Record<MeteredMetric, number>> {
  const rows = await db.select({ metric: usageCounters.metric, used: usageCounters.used }).from(usageCounters)
    .where(and(eq(usageCounters.organizationId, organizationId), or(eq(usageCounters.period, currentPeriod()), eq(usageCounters.period, currentPeriod("daily_emails")))));
  const used = new Map(rows.map((row) => [row.metric, row.used]));
  return { email_sends: used.get("email_sends") ?? 0, daily_emails: used.get("daily_emails") ?? 0 };
}

/**
 * Takes allowance before the work starts. The single statement checks and adds
 * at once, so two requests cannot both take the last unit.
 */
export async function reserveUsage(organizationId: string, metric: MeteredMetric, amount = 1): Promise<{ period: string; release: (count?: number) => Promise<void> }> {
  const period = currentPeriod(metric);
  if (amount <= 0) return { period, release: async () => {} };
  const entitlements = await getEntitlements(organizationId);
  const limit = entitlements.limits[metric];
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
    throw limitError({ plans: entitlements.plans, planKey: entitlements.basePlanKey, planName: entitlements.planName, metric, limit: limit!, used, adding: amount });
  }
  return { period, release: (count = amount) => releaseUsage(organizationId, metric, period, Math.min(count, amount)) };
}

async function releaseUsage(organizationId: string, metric: MeteredMetric, period: string, count: number): Promise<void> {
  if (count <= 0) return;
  await db.update(usageCounters).set({ used: sql`GREATEST(0, ${usageCounters.used} - ${count})`, updatedAt: new Date() })
    .where(and(eq(usageCounters.organizationId, organizationId), eq(usageCounters.period, period), eq(usageCounters.metric, metric)));
}

export type EmailPeriods = { month: string; day: string | null };

/** Takes from the monthly allowance and, on plans that have one, the daily allowance. */
export async function reserveEmails(organizationId: string, count: number): Promise<{ periods: EmailPeriods; release: (amount?: number) => Promise<void> }> {
  const { limits } = await getEntitlements(organizationId);
  const monthly = await reserveUsage(organizationId, "email_sends", count);
  let day: string | null = null;
  if (limits.daily_emails !== null) {
    try {
      day = (await reserveUsage(organizationId, "daily_emails", count)).period;
    } catch (error) {
      await monthly.release();
      throw error;
    }
  }
  const periods = { month: monthly.period, day };
  return { periods, release: (amount = count) => releaseEmails(organizationId, periods, Math.min(amount, count)) };
}

export async function releaseEmails(organizationId: string, periods: EmailPeriods, count: number): Promise<void> {
  await releaseUsage(organizationId, "email_sends", periods.month, count);
  if (periods.day) await releaseUsage(organizationId, "daily_emails", periods.day, count);
}
