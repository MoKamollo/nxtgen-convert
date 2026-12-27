import { enqueueWebhookEvent } from "@/lib/webhooks";
import { db } from "@/db";
import { campaigns, contactConsents, contacts, emailDeliveries, emailSuppressions, organizations } from "@/db/schema";
import { campaignUnsubscribeUrl } from "@/lib/unsubscribe";
import { getAppConfig } from "@/lib/app-config";
import { reserveUsage } from "@/lib/entitlements";
import { EMAIL_NOT_CONFIGURED, isEmailConfigured, resolveSender, sendEmail } from "@/lib/mailer";
import { appendToBody, escapeHtml, marketingFooter, POSTAL_ADDRESS_REQUIRED, unsubscribeHeaders } from "@/lib/marketing-email";
import { PlanLimitError } from "@/lib/plan-rules";
import { and, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { recipientTrackingId, signTracking } from "@/lib/email-tracking";
import { deliveryStatusTotals } from "@/lib/campaign-analytics";

type AudienceFilters = {
  status?: string | string[];
  source?: string | string[];
  tags?: string[];
  minScore?: number;
  uploadedOnly?: boolean;
};

type Recipient = {
  id: string | null;
  email: string;
  firstName: string;
  lastName: string | null;
  status: string | null;
  source: string | null;
  tags: string[];
  score: number | null;
};

type UploadedRecipient = {
  email?: unknown;
  firstName?: unknown;
  lastName?: unknown;
};

export class CampaignSendError extends Error {
  constructor(message: string, public status = 500, public details?: PlanLimitError["details"]) {
    super(message);
  }
}

/** Checked before a broadcast is stored, so a blocked send leaves nothing behind. */
export async function requireMarketingSetup(orgId: string): Promise<{ senderName: string; postalAddress: string }> {
  if (!isEmailConfigured()) throw new CampaignSendError(EMAIL_NOT_CONFIGURED, 503);
  const [organization] = await db.select({ name: organizations.name, postalAddress: organizations.postalAddress })
    .from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!organization?.postalAddress?.trim()) throw new CampaignSendError(POSTAL_ADDRESS_REQUIRED, 409);
  return { senderName: organization.name, postalAddress: organization.postalAddress.trim() };
}

const SENDABLE = new Set(["draft", "scheduled"]);
const ALREADY_SENT = ["accepted", "delivered", "delayed", "bounced", "complained", "suppressed"];

function matchesFilters(contact: Recipient, filters: AudienceFilters) {
  if (filters.status) {
    const allowed = Array.isArray(filters.status) ? filters.status : [filters.status];
    if (!allowed.includes(contact.status ?? "")) return false;
  }
  if (filters.source) {
    const allowed = Array.isArray(filters.source) ? filters.source : [filters.source];
    if (!allowed.includes(contact.source ?? "")) return false;
  }
  if (filters.tags?.length && !filters.tags.some((tag) => contact.tags.includes(tag))) {
    return false;
  }
  if (filters.minScore !== undefined && (contact.score ?? 0) < filters.minScore) {
    return false;
  }
  return true;
}

function injectTracking(html: string, campaignId: string, email: string, appUrl: string) {
  const recipientId = recipientTrackingId(email);
  const withClicks = html.replace(
    /href="(https?:\/\/[^\"]+)"/gi,
    (match, url: string) => url.startsWith(`${appUrl}/api/unsubscribe`) ? match :
      `href="${appUrl}/api/track/click?c=${campaignId}&r=${recipientId}&url=${encodeURIComponent(url)}&sig=${encodeURIComponent(signTracking(campaignId, recipientId, url))}"`,
  );
  const pixelDestination = "open";
  const pixel = `<img src="${appUrl}/api/track/open?c=${campaignId}&r=${recipientId}&sig=${encodeURIComponent(signTracking(campaignId, recipientId, pixelDestination))}" width="1" height="1" style="display:none" alt="" />`;
  return withClicks.includes("</body>")
    ? withClicks.replace("</body>", `${pixel}</body>`)
    : withClicks + pixel;
}

function buildEmailHtml(input: {
  campaign: { id: string; name: string; subject: string | null; content: unknown };
  recipient: Recipient;
  unsubscribeUrl: string;
  appUrl: string;
  senderName: string;
  postalAddress: string;
}) {
  const { campaign, recipient, unsubscribeUrl } = input;
  const fullName = `${recipient.firstName}${recipient.lastName ? ` ${recipient.lastName}` : ""}`;
  // Contact names come from forms and imports, so they are escaped before they enter HTML.
  const values: Record<string, string> = {
    name: escapeHtml(fullName),
    first_name: escapeHtml(recipient.firstName),
    last_name: escapeHtml(recipient.lastName ?? ""),
    unsubscribe_url: unsubscribeUrl,
  };
  const content = typeof campaign.content === "string" && campaign.content.trim()
    ? campaign.content.replace(/\{\{(name|first_name|last_name|unsubscribe_url)\}\}/gi, (_, key: string) => values[key.toLowerCase()])
    : `<!DOCTYPE html><html><body style="margin:0;padding:24px;font-family:Arial,sans-serif;color:#0f172a"><h2>${escapeHtml(campaign.subject ?? campaign.name)}</h2><p>Hi ${values.name},</p></body></html>`;
  const html = appendToBody(content, marketingFooter({ senderName: input.senderName, postalAddress: input.postalAddress, unsubscribeUrl }));
  return injectTracking(html, campaign.id, recipient.email, input.appUrl);
}

function normalizeUploadedRecipients(value: unknown): Recipient[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  for (const raw of value as UploadedRecipient[]) {
    const email = String(raw.email ?? "").trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email) || seen.has(email)) continue;
    seen.add(email);
    recipients.push({
      id: null,
      email,
      firstName: String(raw.firstName ?? "Subscriber").trim() || "Subscriber",
      lastName: String(raw.lastName ?? "").trim() || null,
      status: null,
      source: "csv",
      tags: [],
      score: null,
    });
  }
  return recipients;
}

export async function sendCampaign(orgId: string, campaignId: string) {
  if (!isEmailConfigured()) throw new CampaignSendError(EMAIL_NOT_CONFIGURED, 503);

  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId)))
    .limit(1);
  if (!campaign) throw new CampaignSendError("Campaign not found", 404);
  if (campaign.type !== "email") throw new CampaignSendError("This campaign channel has no verified delivery connector", 409);
  if (campaign.status === "sent") {
    const stats = (campaign.stats ?? {}) as Record<string, number>;
    return {
      success: true,
      alreadySent: true,
      sent: Number(stats.sent ?? 0),
      failed: Number(stats.failed ?? 0),
      bounced: Number(stats.bounced ?? 0),
      total: Number(stats.sent ?? 0) + Number(stats.failed ?? 0),
    };
  }
  if (!SENDABLE.has(campaign.status ?? "")) {
    throw new CampaignSendError("Campaign is not in a sendable state", 400);
  }

  const contactRows = await db
    .select({
      id: contacts.id,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
      status: contacts.status,
      source: contacts.source,
      tags: contacts.tags,
      score: contacts.score,
    })
    .from(contacts)
    .where(and(eq(contacts.organizationId, orgId), isNotNull(contacts.email), isNull(contacts.archivedAt)));

  const existing = contactRows
    .filter((contact): contact is typeof contact & { email: string } => Boolean(contact.email))
    .map<Recipient>((contact) => ({
      id: contact.id,
      email: contact.email.toLowerCase(),
      firstName: contact.firstName,
      lastName: contact.lastName,
      status: contact.status,
      source: contact.source,
      tags: Array.isArray(contact.tags) ? contact.tags : [],
      score: contact.score,
    }));
  const suppressionRows = await db.select({ recipientHash: emailSuppressions.recipientHash })
    .from(emailSuppressions)
    .where(and(eq(emailSuppressions.organizationId, orgId), eq(emailSuppressions.channel, "email")));
  const suppressedRecipientHashes = new Set(suppressionRows.map((row) => row.recipientHash));
  const unsubscribed = new Set(
    existing.filter((contact) => contact.tags.includes("unsubscribed")).map((contact) => contact.email),
  );
  const filters = (campaign.audienceFilters ?? {}) as AudienceFilters;
  const settings = (campaign.settings ?? {}) as Record<string, unknown>;
  const purpose = String(settings.purpose ?? "marketing");
  const consentRows = purpose === "transactional" ? [] : await db.select({
    contactId: contactConsents.contactId,
    status: contactConsents.status,
    expiresAt: contactConsents.expiresAt,
    effectiveAt: contactConsents.effectiveAt,
  }).from(contactConsents).where(and(
    eq(contactConsents.organizationId, orgId),
    eq(contactConsents.channel, "email"),
    eq(contactConsents.purpose, purpose),
  )).orderBy(desc(contactConsents.effectiveAt));
  const latestConsent = new Map<string, { status: string; expiresAt: Date | null }>();
  for (const row of consentRows) if (!latestConsent.has(row.contactId)) latestConsent.set(row.contactId, { status: row.status, expiresAt: row.expiresAt });
  const eligible = existing.filter((contact) => {
    if (unsubscribed.has(contact.email) || suppressedRecipientHashes.has(recipientTrackingId(contact.email))) return false;
    if (purpose === "transactional") return true;
    if (!contact.id) return false;
    const consent = latestConsent.get(contact.id);
    return consent?.status === "granted" && (!consent.expiresAt || consent.expiresAt > new Date());
  });
  // CSV recipients are only sendable when each row carries explicit consent evidence.
  const uploadedRaw = Array.isArray(settings.uploadedRecipients) ? settings.uploadedRecipients as Array<Record<string, unknown>> : [];
  const uploaded = normalizeUploadedRecipients(uploadedRaw.filter((recipient) => purpose === "transactional" || recipient.consentStatus === "granted"))
    .filter((recipient) => !unsubscribed.has(recipient.email) && !suppressedRecipientHashes.has(recipientTrackingId(recipient.email)));

  const selected = filters.uploadedOnly
    ? uploaded
    : eligible.filter((contact) => matchesFilters(contact, filters));
  const recipientMap = new Map<string, Recipient>();
  for (const recipient of selected) recipientMap.set(recipient.email, recipient);
  const recipients = [...recipientMap.values()];
  if (recipients.length === 0) {
    throw new CampaignSendError("No contacts matched the campaign audience", 400);
  }

  const setup = await requireMarketingSetup(orgId);
  const config = await getAppConfig();
  if (!config.appUrl) throw new CampaignSendError("The public app address is not configured, so unsubscribe links cannot be built", 503);
  const sender = await resolveSender(orgId, { fromName: campaign.fromName || setup.senderName, fromEmail: campaign.fromEmail, replyTo: campaign.replyTo });

  // A retry only pays for recipients that were not accepted the first time.
  const accepted = await db.select({ recipientHash: emailDeliveries.recipientHash }).from(emailDeliveries).where(and(
    eq(emailDeliveries.organizationId, orgId),
    eq(emailDeliveries.campaignId, campaignId),
    inArray(emailDeliveries.status, ALREADY_SENT),
  ));
  const acceptedHashes = new Set(accepted.map((row) => row.recipientHash));
  const needed = recipients.filter((recipient) => !acceptedHashes.has(recipientTrackingId(recipient.email))).length;
  let reservation: Awaited<ReturnType<typeof reserveUsage>>;
  try {
    reservation = await reserveUsage(orgId, "email_sends", needed);
  } catch (error) {
    if (error instanceof PlanLimitError) throw new CampaignSendError(error.message, error.status, error.details);
    throw error;
  }
  let acceptedNow = 0;

  const originalStatus = campaign.status ?? "draft";
  await db
    .update(campaigns)
    .set({ status: "sending", sentAt: new Date(), updatedAt: new Date() })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId)));

  try {
    const batchSize = 10;

    for (let index = 0; index < recipients.length; index += batchSize) {
      const batch = recipients.slice(index, index + batchSize);
      await Promise.allSettled(
        batch.map(async (recipient) => {
          const recipientHash = recipientTrackingId(recipient.email);
          const idempotencyKey = `campaign:${campaignId}:recipient:${recipientHash}`;
          const inserted = await db.insert(emailDeliveries).values({
            organizationId: orgId,
            campaignId,
            contactId: recipient.id,
            recipientHash,
            provider: "resend",
            status: "pending",
            idempotencyKey,
            attemptCount: 0,
          }).onConflictDoNothing().returning({ id: emailDeliveries.id, status: emailDeliveries.status });
          const delivery = inserted[0] ?? (await db.select({ id: emailDeliveries.id, status: emailDeliveries.status })
            .from(emailDeliveries)
            .where(eq(emailDeliveries.idempotencyKey, idempotencyKey))
            .limit(1))[0];
          if (!delivery) throw new Error("Unable to create recipient delivery record");
          if (ALREADY_SENT.includes(delivery.status)) return;

          await db.update(emailDeliveries).set({
            status: "sending",
            attemptCount: sql`${emailDeliveries.attemptCount} + 1`,
            lastError: null,
            updatedAt: new Date(),
          }).where(and(eq(emailDeliveries.id, delivery.id), eq(emailDeliveries.organizationId, orgId)));

          try {
            const unsubscribeUrl = campaignUnsubscribeUrl(config.appUrl, campaignId, delivery.id);
            const result = await sendEmail({
              from: sender.from,
              ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
              to: recipient.email,
              subject: campaign.subject ?? campaign.name,
              html: buildEmailHtml({ campaign: { ...campaign, id: campaignId }, recipient, unsubscribeUrl, appUrl: config.appUrl, ...setup }),
              headers: { "X-NxtGen-Delivery-Id": delivery.id, ...unsubscribeHeaders(unsubscribeUrl, config.unsubscribeEmail || config.supportEmail) },
              tags: [{ name: "nxtgen_delivery_id", value: delivery.id }],
            });
            acceptedNow += 1;
            await db.update(emailDeliveries).set({
              status: "accepted",
              providerMessageId: result.id,
              acceptedAt: new Date(),
              updatedAt: new Date(),
            }).where(and(eq(emailDeliveries.id, delivery.id), eq(emailDeliveries.organizationId, orgId)));
          } catch (error) {
            const message = error instanceof Error ? error.message : "Email provider request failed";
            await db.update(emailDeliveries).set({
              status: "failed",
              lastError: message.slice(0, 2000),
              failedAt: new Date(),
              updatedAt: new Date(),
            }).where(and(eq(emailDeliveries.id, delivery.id), eq(emailDeliveries.organizationId, orgId)));
            throw error;
          }
        }),
      );
      if (index + batchSize < recipients.length) await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const deliveryCounts = await db.select({ status: emailDeliveries.status, total: count() })
      .from(emailDeliveries)
      .where(and(eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, campaignId)))
      .groupBy(emailDeliveries.status);
    const totals = new Map<string, number>(deliveryCounts.map((row) => [String(row.status), Number(row.total)]));
    const stats = deliveryStatusTotals(totals, campaign.stats);
    const sent = stats.sent;
    const failed = stats.failed;
    await db
      .update(campaigns)
      .set({ status: "sent", stats, updatedAt: new Date() })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId)));
    await enqueueWebhookEvent(orgId, "campaign.sent", { campaignId, stats, occurredAt: new Date().toISOString() });
    return { success: failed === 0, sent, failed, total: recipients.length };
  } catch (error) {
    await db
      .update(campaigns)
      .set({ status: originalStatus as "draft" | "scheduled", sentAt: null, updatedAt: new Date() })
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId)));
    throw error;
  } finally {
    await reservation.release(needed - acceptedNow);
  }
}
