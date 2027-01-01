import { NextResponse } from "next/server";
import { AiServiceError } from "@/lib/ai";
import type { Entitlements } from "@/lib/entitlements";
import { nextPlan, PlanLimitError, upgradeRef } from "@/lib/plan-rules";

/** A used-up plan answers 402 like every other limit. Anything else says what the user can do. */
export function aiFailure(source: string, error: unknown, entitlements: Entitlements): NextResponse {
  if (error instanceof AiServiceError) {
    if (error.code === "plan_limit_reached") {
      throw new PlanLimitError(error.message, { code: "plan_limit", upgradePlan: upgradeRef(nextPlan(entitlements.plans, entitlements.basePlanKey)) });
    }
    console.error(`[${source}] AI service:`, error.code);
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error(`[${source}]`, error instanceof Error ? error.message : error);
  return NextResponse.json({ error: "The AI could not answer. Please try again." }, { status: 502 });
}
