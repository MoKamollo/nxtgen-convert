import { NextRequest, NextResponse } from "next/server";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { checkoutIsOpen } from "@/lib/billing-client";
import { canBuyOnline, countContacts, countSeats, countWorkflows, getEntitlements, getMonthlyUsage } from "@/lib/entitlements";
import { toPublicPlan } from "@/lib/plan-rules";
import { refreshPlan } from "@/lib/plan-refresh";
import { latestPlanChoice } from "@/lib/terms-acceptance";

async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const userId = request.headers.get("x-user-id")!;
  await refreshPlan(orgId, { force: true });
  const [entitlements, contacts, seats, workflowCount, monthly, config, choice] = await Promise.all([
    getEntitlements(orgId), countContacts(orgId), countSeats(orgId), countWorkflows(orgId), getMonthlyUsage(orgId), getAppConfig(), latestPlanChoice(userId),
  ]);
  const { limits, planKey, planName, contactSales } = entitlements;
  const current = entitlements.plans.find((plan) => plan.key === planKey);
  const chosen = entitlements.plans.find((plan) => plan.key === choice.planKey && plan.isActive);
  const pendingChoice = chosen && chosen.key !== planKey && (!current || chosen.sortOrder > current.sortOrder)
    ? { key: chosen.key, name: chosen.name, billingPeriod: choice.billingPeriod ?? "monthly" } : null;
  return NextResponse.json({
    data: {
      plan: { key: planKey, name: planName, contactSales },
      usage: [
        { metric: "contacts", label: "Contacts", used: contacts, limit: limits.contacts },
        { metric: "seats", label: "Team members", used: seats.members, limit: limits.seats },
        { metric: "email_sends", label: "Emails sent this month", used: monthly.email_sends, limit: limits.email_sends },
        ...(limits.daily_emails === null ? [] : [{ metric: "daily_emails", label: "Emails sent today", used: monthly.daily_emails, limit: limits.daily_emails }]),
        { metric: "ai_requests", label: "AI requests this month", used: monthly.ai_requests, limit: limits.ai_requests },
        { metric: "workflows", label: "Workflows", used: workflowCount, limit: limits.workflows },
      ].map((row) => contactSales ? { ...row, limit: null } : row),
      plans: entitlements.plans.filter((plan) => plan.isActive).map((plan) => ({
        ...toPublicPlan(plan, config.brandName || undefined),
        current: plan.key === planKey,
      })),
      pendingChoice,
      checkoutOpen: checkoutIsOpen() && canBuyOnline(entitlements),
      paidOnline: entitlements.planSource === "billing" && Boolean(current?.monthlyPriceCents || contactSales),
      contactUrl: config.contactUrl || (config.supportEmail ? `mailto:${config.supportEmail}` : null),
      supportEmail: config.supportEmail || null,
      refund: config.refundUrl ? { days: Number(config.refundDays) || null, url: config.refundUrl } : null,
    },
  });
}

export const GET = withApiGuard(GETHandler);
