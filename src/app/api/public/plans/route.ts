import { NextResponse } from "next/server";
import { getAppConfig } from "@/lib/app-config";
import { getPricedCatalog } from "@/lib/plan-catalog";
import { toPublicPlan } from "@/lib/plan-rules";

export const dynamic = "force-dynamic";

// Public prices, read by the sales page from another origin. No cookies are used.
const HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
};

export async function GET() {
  try {
    const [{ plans }, config] = await Promise.all([getPricedCatalog(), getAppConfig()]);
    return NextResponse.json({ plans: plans.filter((plan) => plan.isActive).map((plan) => toPublicPlan(plan, config.brandName || undefined)), contactUrl: config.contactUrl || null, refund: config.refundUrl ? { days: Number(config.refundDays) || null, url: config.refundUrl } : null }, { headers: HEADERS });
  } catch (error) {
    console.error("[public-plans]", error);
    return NextResponse.json({ error: "Plans are temporarily unavailable" }, { status: 503, headers: { ...HEADERS, "Cache-Control": "no-store" } });
  }
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: HEADERS });
}
