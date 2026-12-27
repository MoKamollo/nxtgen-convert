import { pool } from "@/db";
import { matchPlan, sortPlans, type PlanMatch, type PlanRow } from "@/lib/plan-rules";

const CACHE_MS = 60_000;
type Catalog = { plans: PlanRow[]; aliases: Map<string, string | null> };
let cached: { catalog: Catalog; expires: number } | null = null;

export async function getPlanCatalog(): Promise<Catalog> {
  if (cached && cached.expires > Date.now()) return cached.catalog;
  const [plans, aliases] = await Promise.all([
    pool.query<PlanRow>(`SELECT key, name, sort_order AS "sortOrder", currency,
      monthly_price_cents AS "monthlyPriceCents", yearly_price_cents AS "yearlyPriceCents",
      contact_sales AS "contactSales", is_active AS "isActive", contact_limit AS "contactLimit",
      seat_limit AS "seatLimit", ai_request_limit AS "aiRequestLimit", email_send_limit AS "emailSendLimit",
      daily_email_limit AS "dailyEmailLimit",
      workflow_limit AS "workflowLimit", pipeline_limit AS "pipelineLimit", client_workspace_limit AS "clientWorkspaceLimit",
      email_badge AS "emailBadge", bounce_pause_bps AS "bouncePauseBps", complaint_pause_bps AS "complaintPauseBps",
      coming_soon AS "comingSoon", features FROM plans`),
    pool.query<{ alias: string; planKey: string | null }>(`SELECT alias, plan_key AS "planKey" FROM plan_aliases`),
  ]);
  const catalog = { plans: sortPlans(plans.rows), aliases: new Map(aliases.rows.map((row) => [row.alias, row.planKey])) };
  cached = { catalog, expires: Date.now() + CACHE_MS };
  return catalog;
}

/** The one place that turns a plan name from another service into a catalog key. */
export async function resolvePlan(raw: unknown): Promise<PlanMatch> {
  const { plans, aliases } = await getPlanCatalog();
  const match = matchPlan(raw, aliases, plans);
  if (match.status === "unknown") {
    console.warn(`[plans] unknown plan name ${JSON.stringify(String(raw ?? "").slice(0, 60))}, using ${match.key}`);
  }
  return match;
}
