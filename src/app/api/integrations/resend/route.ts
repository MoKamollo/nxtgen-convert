import { and, desc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { integrationEventReceipts } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { isSystemEmailConfigured, SYSTEM_EMAIL_NOT_CONFIGURED } from "@/lib/mailer";
import { parseSender } from "@/lib/sender-address";

/** Says what is set up, never the values. */
async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const [config, [lastEvent]] = await Promise.all([
    getAppConfig(),
    db.select({ type: integrationEventReceipts.eventType, receivedAt: integrationEventReceipts.receivedAt, status: integrationEventReceipts.status })
      .from(integrationEventReceipts)
      .where(and(eq(integrationEventReceipts.organizationId, orgId), eq(integrationEventReceipts.provider, "resend")))
      .orderBy(desc(integrationEventReceipts.receivedAt)).limit(1),
  ]);
  const configured = isSystemEmailConfigured();
  const webhookConfigured = Boolean(process.env.RESEND_WEBHOOK_SECRET);
  return NextResponse.json({
    data: {
      provider: "resend",
      status: configured ? "connected" : "disconnected",
      healthStatus: !configured ? "not_configured" : webhookConfigured ? "configured" : "webhook_missing",
      lastError: configured ? null : SYSTEM_EMAIL_NOT_CONFIGURED,
      webhookConfigured,
      lastWebhook: lastEvent ?? null,
      platformSender: parseSender(config.defaultSender)?.email ?? null,
    },
    requirements: configured && webhookConfigured ? [] : ["Resend key", "Resend webhook secret"].slice(configured ? 1 : 0, webhookConfigured ? 1 : 2),
  });
}

export const GET = withApiGuard(GETHandler);
