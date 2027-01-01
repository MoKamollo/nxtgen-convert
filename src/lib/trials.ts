import { and, eq, or } from "drizzle-orm";
import { db } from "@/db";
import { organizationMemberships, planTrials, users } from "@/db/schema";
import { fetchTrialDays } from "@/lib/ai";
import { getEntitlements, type Entitlements } from "@/lib/entitlements";
import { trialPlans, type PlanRow } from "@/lib/plan-rules";
import { hashSensitive } from "@/lib/request-security";

const DAY_MS = 86_400_000;

/** One trial per account, so it follows the owner's email and not the workspace. Only a fingerprint is kept. */
async function ownerAccount(organizationId: string, userId: string): Promise<string | null> {
  const [row] = await db.select({ email: users.email, role: organizationMemberships.role }).from(organizationMemberships)
    .innerJoin(users, eq(users.id, organizationMemberships.userId))
    .where(and(eq(organizationMemberships.organizationId, organizationId), eq(organizationMemberships.userId, userId), eq(organizationMemberships.status, "active"))).limit(1);
  const email = row?.role === "owner" ? row.email.trim().toLowerCase() : "";
  return email ? hashSensitive(`trial:${email}`) : null;
}

async function trialUsed(organizationId: string, accountHash: string): Promise<boolean> {
  const [row] = await db.select({ id: planTrials.id }).from(planTrials)
    .where(or(eq(planTrials.organizationId, organizationId), eq(planTrials.accountHash, accountHash))).limit(1);
  return Boolean(row);
}

export type TrialOffer = { days: number; plans: PlanRow[] };

/** What this person may try now, or null. */
export async function trialOffer(organizationId: string, userId: string, entitlements: Entitlements): Promise<TrialOffer | null> {
  const plans = entitlements.planSource === "manual" ? [] : trialPlans(entitlements.plans, entitlements.basePlanKey);
  if (!plans.length || entitlements.trial) return null;
  const accountHash = await ownerAccount(organizationId, userId);
  if (!accountHash || await trialUsed(organizationId, accountHash)) return null;
  const days = await fetchTrialDays();
  return days ? { days, plans } : null;
}

export type TrialStart = { planKey: string; endsAt: Date } | { error: string; status: number };

/** The length is read now and the end date is saved, so a later change never moves a running trial. */
export async function startTrial(organizationId: string, userId: string, planKey: unknown): Promise<TrialStart> {
  const entitlements = await getEntitlements(organizationId);
  const accountHash = await ownerAccount(organizationId, userId);
  if (!accountHash) return { error: "Only the workspace owner can start a trial.", status: 403 };
  const used = { error: "This account has already used its free trial.", status: 409 };
  if (await trialUsed(organizationId, accountHash)) return used;
  const plan = entitlements.planSource === "manual" ? undefined : trialPlans(entitlements.plans, entitlements.basePlanKey).find((row) => row.key === planKey);
  if (!plan || !entitlements.basePlanKey) return { error: "That plan is not available as a trial for this workspace.", status: 422 };
  const days = await fetchTrialDays();
  if (days === null) return { error: "The trial could not be started right now. Please try again shortly.", status: 503 };
  if (days === 0) return { error: "Free trials are not available right now.", status: 409 };
  const startedAt = new Date(), endsAt = new Date(startedAt.getTime() + days * DAY_MS);
  // Both unique keys decide, so two requests at once cannot start two trials.
  const [row] = await db.insert(planTrials)
    .values({ organizationId, accountHash, basePlanKey: entitlements.basePlanKey, planKey: plan.key, startedAt, endsAt })
    .onConflictDoNothing().returning({ id: planTrials.id });
  return row ? { planKey: plan.key, endsAt } : used;
}
