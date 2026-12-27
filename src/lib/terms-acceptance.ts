import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { termsAcceptances } from "@/db/schema";
import { getAppConfig } from "@/lib/app-config";
import { getPlanCatalog } from "@/lib/plan-catalog";
import { normalizeBillingPeriod } from "@/lib/plan-rules";
import { hashSensitive } from "@/lib/request-security";

const emailHash = (email: string) => hashSensitive(`email:${email.trim().toLowerCase()}`);

export type PlanChoice = { planKey: string | null; billingPeriod: "monthly" | "yearly" | null };

/** Only a plan that is on sale can be carried through sign-up. */
export async function readPlanChoice(plan: unknown, period: unknown): Promise<PlanChoice> {
  const key = String(plan ?? "").trim().toLowerCase();
  if (!key) return { planKey: null, billingPeriod: null };
  const { plans } = await getPlanCatalog();
  const match = plans.find((row) => row.key === key && row.isActive && !row.contactSales);
  return match ? { planKey: match.key, billingPeriod: normalizeBillingPeriod(period) ?? "monthly" } : { planKey: null, billingPeriod: null };
}

export async function recordTermsAcceptance(input: { email: string; source: "sign_up" | "google"; ip: string; choice: PlanChoice; userId?: string }): Promise<string> {
  const config = await getAppConfig();
  const [row] = await db.insert(termsAcceptances).values({
    emailHash: emailHash(input.email),
    userId: input.userId ?? null,
    claimedAt: input.userId ? new Date() : null,
    termsVersion: config.termsVersion || null,
    termsUrl: config.termsUrl || null,
    privacyUrl: config.privacyUrl || null,
    source: input.source,
    ipHash: hashSensitive(input.ip),
    selectedPlanKey: input.choice.planKey,
    selectedBillingPeriod: input.choice.billingPeriod,
  }).returning({ id: termsAcceptances.id });
  return row.id;
}

export async function discardTermsAcceptance(id: string): Promise<void> {
  await db.delete(termsAcceptances).where(and(eq(termsAcceptances.id, id), isNull(termsAcceptances.userId)));
}

/** Links what was accepted at sign-up to the user once the email is verified. */
export async function claimTermsAcceptance(email: string, userId: string): Promise<void> {
  await db.update(termsAcceptances).set({ userId, claimedAt: new Date() })
    .where(and(eq(termsAcceptances.emailHash, emailHash(email)), isNull(termsAcceptances.userId)));
}

export async function latestPlanChoice(userId: string): Promise<PlanChoice> {
  const [row] = await db.select({ planKey: termsAcceptances.selectedPlanKey, billingPeriod: termsAcceptances.selectedBillingPeriod })
    .from(termsAcceptances).where(eq(termsAcceptances.userId, userId)).orderBy(desc(termsAcceptances.acceptedAt)).limit(1);
  return { planKey: row?.planKey ?? null, billingPeriod: normalizeBillingPeriod(row?.billingPeriod) };
}

export async function hasTermsAcceptance(userId: string): Promise<boolean> {
  const [row] = await db.select({ id: termsAcceptances.id }).from(termsAcceptances).where(eq(termsAcceptances.userId, userId)).limit(1);
  return Boolean(row);
}
