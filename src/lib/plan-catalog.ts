import { pool } from "@/db";
import { sortPlans, type PlanRow } from "@/lib/plan-rules";

const CACHE_MS = 60_000;
type Catalog = { plans: PlanRow[] };
let cached: { catalog: Catalog; expires: number } | null = null;

export async function getPlanCatalog(): Promise<Catalog> {
  if (cached && cached.expires > Date.now()) return cached.catalog;
  const plans = await pool.query<PlanRow>(`SELECT key, name, sort_order AS "sortOrder", currency,
      monthly_price_cents AS "monthlyPriceCents", yearly_price_cents AS "yearlyPriceCents",
      contact_sales AS "contactSales", is_active AS "isActive", contact_limit AS "contactLimit",
      seat_limit AS "seatLimit", ai_request_limit AS "aiRequestLimit", email_send_limit AS "emailSendLimit",
      daily_email_limit AS "dailyEmailLimit",
      workflow_limit AS "workflowLimit", pipeline_limit AS "pipelineLimit", client_workspace_limit AS "clientWorkspaceLimit",
      email_badge AS "emailBadge", bounce_pause_bps AS "bouncePauseBps", complaint_pause_bps AS "complaintPauseBps",
      coming_soon AS "comingSoon", features FROM plans`);
  const catalog = { plans: sortPlans(plans.rows) };
  cached = { catalog, expires: Date.now() + CACHE_MS };
  return catalog;
}
