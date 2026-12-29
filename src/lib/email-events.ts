import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { emailDeliveries, emailSuppressions, integrationEventReceipts, organizations } from "@/db/schema";
import { recipientTrackingId } from "@/lib/email-tracking";
import { getEntitlements, getMonthlyUsage } from "@/lib/entitlements";
import { recordOperationalEvent } from "@/lib/operations";
import { pauseReason } from "@/lib/plan-rules";
import { shouldApplyResendStatus as shouldApplyStatus } from "@/lib/resend-webhook";

export type EmailEvent = {
  provider: "ses" | "resend";
  eventId: string;
  type: string;
  status: string | null;
  deliveryId: string | null;
  /** Used for email outside the campaign ledger, such as workflow email. */
  recipients: string[];
  messageId: string | null;
  error: string | null;
  at: Date;
};

const SUPPRESS = ["bounced", "complained", "suppressed"];
const BOUNCE_TYPES = ["email.bounced", "ses.bounce"];
const COMPLAINT_TYPES = ["email.complained", "ses.complaint"];
const BUCKETS: Record<string, "delivered" | "bounced" | "failed" | undefined> = {
  delivered: "delivered", complained: "delivered", bounced: "bounced", failed: "failed", suppressed: "failed",
};

/** Moves one delivery between the campaign totals. Counting every row again would be slow on large campaigns. */
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function moveCampaignTotal(tx: Transaction, organizationId: string, campaignId: string, from: string, to: string) {
  const before = BUCKETS[from], after = BUCKETS[to];
  if (before === after) return;
  let stats = sql`COALESCE(stats, '{}'::jsonb)`;
  for (const [bucket, step] of [[before, -1], [after, 1]] as const) {
    if (bucket) stats = sql`jsonb_set(${stats}, ARRAY[${bucket}::text], to_jsonb(GREATEST(0, COALESCE((stats->>${bucket}::text)::int, 0) + ${step}::int)), true)`;
  }
  await tx.execute(sql`UPDATE campaigns SET stats = ${stats}, updated_at = now() WHERE id = ${campaignId} AND organization_id = ${organizationId}`);
}

/** Pauses a workspace whose plan has bounce or complaint limits. Only support can switch it on again. */
export async function checkSendingHealth(organizationId: string): Promise<void> {
  const { plan } = await getEntitlements(organizationId);
  if (!plan || (plan.bouncePauseBps === null && plan.complaintPauseBps === null)) return;
  const [organization] = await db.select({ pausedAt: organizations.sendingPausedAt, resumedAt: organizations.sendingResumedAt })
    .from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  if (!organization || organization.pausedAt) return;
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const since = organization.resumedAt && organization.resumedAt > monthStart ? organization.resumedAt : monthStart;
  const [rows, usage] = await Promise.all([
    db.select({ type: integrationEventReceipts.eventType, total: sql<number>`count(*)::int` }).from(integrationEventReceipts)
      .where(and(eq(integrationEventReceipts.organizationId, organizationId), gte(integrationEventReceipts.receivedAt, since),
        inArray(integrationEventReceipts.eventType, [...BOUNCE_TYPES, ...COMPLAINT_TYPES])))
      .groupBy(integrationEventReceipts.eventType),
    getMonthlyUsage(organizationId),
  ]);
  const total = (types: string[]) => rows.filter((row) => types.includes(row.type)).reduce((sum, row) => sum + Number(row.total), 0);
  const health = { sent: usage.email_sends, bounces: total(BOUNCE_TYPES), complaints: total(COMPLAINT_TYPES) };
  const reason = pauseReason(plan, health);
  if (!reason) return;
  await db.update(organizations).set({ sendingPausedAt: now, sendingPauseReason: reason, updatedAt: now }).where(eq(organizations.id, organizationId));
  await recordOperationalEvent({
    organizationId, severity: "critical", component: "email", event: "sending_paused", errorCode: reason,
    message: `Sending paused: ${health.bounces} bounces and ${health.complaints} complaints in ${health.sent} emails this month`, metadata: health,
  });
}

/** Runs inside the workspace's own database context. */
export async function applyEmailEvent(organizationId: string, event: EmailEvent): Promise<"applied" | "duplicate" | "not_ready"> {
  const [known] = event.deliveryId ? await db.select({ id: emailDeliveries.id }).from(emailDeliveries)
    .where(and(eq(emailDeliveries.organizationId, organizationId), eq(emailDeliveries.id, event.deliveryId))).limit(1) : [null];
  if (event.deliveryId && !known) return "not_ready";

  const [receipt] = await db.insert(integrationEventReceipts).values({
    organizationId, provider: event.provider, externalEventId: event.eventId, eventType: event.type, status: "received",
  }).onConflictDoNothing().returning({ id: integrationEventReceipts.id });
  if (!receipt) return "duplicate";

  const finish = (status: string, error: string | null) => db.update(integrationEventReceipts).set({ status, error, processedAt: new Date() })
    .where(and(eq(integrationEventReceipts.organizationId, organizationId), eq(integrationEventReceipts.id, receipt.id)));
  try {
    const status = event.status;
    let hashes = event.recipients.map((email) => recipientTrackingId(email.trim().toLowerCase()));
    if (known && status) {
      const moved = await db.transaction(async (tx) => {
        const [delivery] = await tx.select().from(emailDeliveries)
          .where(and(eq(emailDeliveries.organizationId, organizationId), eq(emailDeliveries.id, known.id))).for("update").limit(1);
        if (!delivery) throw new Error("Campaign delivery no longer exists");
        if (!shouldApplyStatus(delivery.status, status)) return delivery;
        await tx.update(emailDeliveries).set({
          status,
          providerMessageId: delivery.providerMessageId ?? event.messageId,
          acceptedAt: delivery.acceptedAt ?? event.at,
          deliveredAt: status === "delivered" ? event.at : delivery.deliveredAt,
          failedAt: ["bounced", "complained", "failed", "suppressed"].includes(status) ? event.at : delivery.failedAt,
          lastError: event.error,
          updatedAt: new Date(),
        }).where(eq(emailDeliveries.id, delivery.id));
        await moveCampaignTotal(tx, organizationId, delivery.campaignId, delivery.status, status);
        return delivery;
      });
      hashes = [moved.recipientHash];
    }
    if (status && SUPPRESS.includes(status)) {
      if (hashes.length) await db.insert(emailSuppressions).values(hashes.map((recipientHash) => ({
        organizationId, recipientHash, channel: "email", reason: status, source: `${event.provider}_webhook`,
      }))).onConflictDoNothing();
      await checkSendingHealth(organizationId);
    }
    await finish("processed", null);
    return "applied";
  } catch (error) {
    const message = error instanceof Error ? error.message : "Webhook processing failed";
    await finish("failed", message.slice(0, 2000));
    await recordOperationalEvent({
      organizationId, severity: "error", component: `${event.provider}_webhook`, event: "processing_failed",
      errorCode: error instanceof Error ? error.name : "unknown_error", message,
      metadata: { providerEventId: event.eventId, eventType: event.type, deliveryId: event.deliveryId },
    });
    throw error;
  }
}
