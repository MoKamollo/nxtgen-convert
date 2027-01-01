import { NextRequest, NextResponse } from "next/server";
import { withApiGuard } from "@/lib/api-guard";
import { startTrial } from "@/lib/trials";

async function POSTHandler(request: NextRequest) {
  const body = await request.json().catch(() => null) as { plan?: unknown } | null;
  const trial = await startTrial(request.headers.get("x-tenant-id")!, request.headers.get("x-user-id")!, body?.plan);
  if ("error" in trial) return NextResponse.json({ error: trial.error }, { status: trial.status });
  return NextResponse.json({ data: { plan: trial.planKey, endsAt: trial.endsAt.toISOString() } }, { status: 201 });
}

export const POST = withApiGuard(POSTHandler);
