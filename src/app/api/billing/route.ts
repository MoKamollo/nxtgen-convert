import { NextRequest, NextResponse } from "next/server";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { checkoutIsOpen } from "@/lib/billing-client";
import { fetchAiUsage } from "@/lib/ai";
import { aiCaller, canBuyOnline, countContacts, countSeats, countWorkflows, getEntitlements, getMonthlyUsage } from "@/lib/entitlements";
import { getPricedCatalog } from "@/lib/plan-catalog";
import { lowestPlanKey, toPublicPlan } from "@/lib/plan-rules";
import { refreshPlan } from "@/lib/plan-refresh";
import { latestPlanChoice } from "@/lib/terms-acceptance";
import { trialOffer } from "@/lib/trials";

async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const userId = request.headers.get("x-user-id")!;
  await refreshPlan(orgId, { force: true });
  const [entitlements, contacts, seats, workflowCount, monthly, config, choice, catalog] = await Promise.all([
    getEntitlements(orgId), countContacts(orgId), countSeats(orgId), countWorkflows(orgId), getMonthlyUsage(orgId), getAppConfig(), latestPlanChoice(userId), getPricedCatalog(),
  ]);
  const { limits, planKey, basePlanKey, planName, contactSales, trial } = entitlements;
  const [ai, offer] = await Promise.all([fetchAiUsage(aiCaller(orgId, entitlements)), trialOffer(orgId, userId, entitlements)]);
  const current = entitlements.plans.find((plan) => plan.key === basePlanKey);
  const chosen = entitlements.plans.find((plan) => plan.key === choice.planKey && plan.isActive);
  const pendingChoice = chosen && chosen.key !== basePlanKey && (!current || chosen.sortOrder > current.sortOrder)
    ? { key: chosen.key, name: chosen.name, billingPeriod: choice.billingPeriod ?? "monthly" } : null;
  return NextResponse.json({
    data: {
      plan: { key: planKey, name: planName, contactSales },
      usage: [
        { metric: "contacts", label: "Contacts", used: contacts, limit: limits.contacts },
        { metric: "seats", label: "Team members", used: seats.members, limit: limits.seats },
        { metric: "email_sends", label: "Emails sent this month", used: monthly.email_sends, limit: limits.email_sends },
        ...(limits.daily_emails === null ? [] : [{ metric: "daily_emails", label: "Emails sent today", used: monthly.daily_emails, limit: limits.daily_emails }]),
        ...(ai ? [{ metric: "ai_requests", label: ai.wholeTrial ? "AI requests in your trial" : "AI requests this month", used: ai.used, limit: ai.limit }] : []),
        { metric: "workflows", label: "Workflows", used: workflowCount, limit: limits.workflows },
      ].map((row) => contactSales ? { ...row, limit: null } : row),
      plans: catalog.plans.filter((plan) => plan.isActive).map((plan) => ({
        ...toPublicPlan(plan, config.brandName || undefined),
        current: plan.key === basePlanKey,
      })),
      trial: trial ? { endsAt: trial.endsAt.toISOString(), daysLeft: Math.max(1, Math.ceil((trial.endsAt.getTime() - Date.now()) / 86_400_000)), basePlanName: current?.name ?? "" } : null,
      trialOffer: offer ? { days: offer.days, plans: offer.plans.map(({ key, name }) => ({ key, name })) } : null,
      pendingChoice,
      checkoutOpen: checkoutIsOpen() && catalog.prices !== null && canBuyOnline(entitlements),
      paidOnline: entitlements.planSource === "billing" && basePlanKey !== lowestPlanKey(entitlements.plans),
      contactUrl: config.contactUrl || (config.supportEmail ? `mailto:${config.supportEmail}` : null),
      supportEmail: config.supportEmail || null,
      refund: config.refundUrl ? { days: Number(config.refundDays) || null, url: config.refundUrl } : null,
    },
  });
}

export const GET = withApiGuard(GETHandler);
