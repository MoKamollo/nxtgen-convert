import { and, desc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { integrationEventReceipts, sendingDomains } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { EMAIL_NOT_CONFIGURED, isEmailConfigured } from "@/lib/mailer";
import { parseSender } from "@/lib/sender-address";

/** Says what is set up, never the values. */
async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const [config, [lastEvent], domains] = await Promise.all([
    getAppConfig(),
    db.select({ type: integrationEventReceipts.eventType, receivedAt: integrationEventReceipts.receivedAt, status: integrationEventReceipts.status })
      .from(integrationEventReceipts)
      .where(and(eq(integrationEventReceipts.organizationId, orgId), eq(integrationEventReceipts.provider, "resend")))
      .orderBy(desc(integrationEventReceipts.receivedAt)).limit(1),
    db.select({ status: sendingDomains.status }).from(sendingDomains).where(eq(sendingDomains.organizationId, orgId)),
  ]);
  const configured = isEmailConfigured();
  const webhookConfigured = Boolean(process.env.RESEND_WEBHOOK_SECRET);
  return NextResponse.json({
    data: {
      provider: "resend",
      status: configured ? "connected" : "disconnected",
      healthStatus: !configured ? "not_configured" : webhookConfigured ? "configured" : "webhook_missing",
      lastError: configured ? null : EMAIL_NOT_CONFIGURED,
      webhookConfigured,
      lastWebhook: lastEvent ?? null,
      platformSender: parseSender(config.defaultSender)?.email ?? null,
      verifiedDomains: domains.filter((domain) => domain.status === "verified").length,
      totalDomains: domains.length,
    },
    requirements: configured && webhookConfigured ? [] : ["Resend key", "Resend webhook secret"].slice(configured ? 1 : 0, webhookConfigured ? 1 : 2),
  });
}

export const GET = withApiGuard(GETHandler);
