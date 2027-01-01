import { pool } from "@/db";
import { getAiPlanLimits } from "@/lib/ai";
import { sortPlans, type PlanRow, type PricedPlan } from "@/lib/plan-rules";
import { getPriceList, type PriceList } from "@/lib/prices";

const CACHE_MS = 60_000;
type Catalog = { plans: PlanRow[] };
let cached: { catalog: Catalog; expires: number } | null = null;

export async function getPlanCatalog(): Promise<Catalog> {
  if (cached && cached.expires > Date.now()) return cached.catalog;
  const plans = await pool.query<PlanRow>(`SELECT key, name, sort_order AS "sortOrder",
      contact_sales AS "contactSales", is_active AS "isActive", contact_limit AS "contactLimit",
      seat_limit AS "seatLimit", email_send_limit AS "emailSendLimit",
      daily_email_limit AS "dailyEmailLimit",
      workflow_limit AS "workflowLimit", pipeline_limit AS "pipelineLimit", client_workspace_limit AS "clientWorkspaceLimit",
      email_badge AS "emailBadge", bounce_pause_bps AS "bouncePauseBps", complaint_pause_bps AS "complaintPauseBps",
      coming_soon AS "comingSoon", features FROM plans`);
  const catalog = { plans: sortPlans(plans.rows) };
  cached = { catalog, expires: Date.now() + CACHE_MS };
  return catalog;
}

export type PricedCatalog = { plans: PricedPlan[]; prices: PriceList | null };

/** The catalog as shown and sold. Only screens with prices call this, so plan checks never wait for the price list. */
export async function getPricedCatalog(): Promise<PricedCatalog> {
  const [{ plans }, prices, aiLimits] = await Promise.all([getPlanCatalog(), getPriceList(), getAiPlanLimits()]);
  return {
    prices,
    plans: plans.map((plan) => {
      const price = prices?.get(plan.key);
      return {
        ...plan,
        currency: price?.currency ?? "USD",
        monthlyPriceCents: price?.monthlyPriceCents ?? null,
        yearlyPriceCents: price?.yearlyPriceCents ?? null,
        yearlyPerMonthCents: price?.yearlyPerMonthCents ?? null,
        yearlySavingPercent: price?.yearlySavingPercent ?? null,
        aiRequestLimit: aiLimits?.get(plan.key),
      };
    }),
  };
}
