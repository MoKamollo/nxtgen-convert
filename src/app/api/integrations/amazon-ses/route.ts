import { and, desc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { integrationEventReceipts } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { EMAIL_NOT_CONFIGURED } from "@/lib/mailer";
import { missingSesSettings } from "@/lib/ses";

/** Says what is set up, never the values. */
async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const missing = missingSesSettings();
  const [lastEvent] = await db.select({ type: integrationEventReceipts.eventType, receivedAt: integrationEventReceipts.receivedAt, status: integrationEventReceipts.status })
    .from(integrationEventReceipts)
    .where(and(eq(integrationEventReceipts.organizationId, orgId), eq(integrationEventReceipts.provider, "ses")))
    .orderBy(desc(integrationEventReceipts.receivedAt)).limit(1);
  return NextResponse.json({
    data: {
      provider: "ses",
      status: missing.length ? "disconnected" : "connected",
      healthStatus: missing.length ? "not_configured" : "configured",
      lastError: missing.length ? EMAIL_NOT_CONFIGURED : null,
      lastWebhook: lastEvent ?? null,
    },
    requirements: missing,
  });
}

export const GET = withApiGuard(GETHandler);
