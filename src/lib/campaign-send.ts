import { enqueueWebhookEvent } from "@/lib/webhooks";
import { db, withTenantDatabase } from "@/db";
import { campaigns, contactConsents, contacts, emailDeliveries, emailSuppressions, organizations } from "@/db/schema";
import { campaignUnsubscribeUrl } from "@/lib/unsubscribe";
import { getAppConfig } from "@/lib/app-config";
import { releaseEmails, reserveEmails, type EmailPeriods } from "@/lib/entitlements";
import { assertSendingAllowed, EMAIL_NOT_CONFIGURED, isEmailConfigured, pausedReason, planBadge, resolveSender, SendingPausedError } from "@/lib/mailer";
import { isQStashConfigured, publishQStashMessage } from "@/lib/qstash";
import { sendWithSes, sesPerSecond, shouldHoldEmail } from "@/lib/ses";
import { appendToBody, escapeHtml, marketingFooter, POSTAL_ADDRESS_REQUIRED, unsubscribeHeaders } from "@/lib/marketing-email";
import { PlanLimitError } from "@/lib/plan-rules";
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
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
  constructor(message: string, public status = 500, public details?: PlanLimitError["details"] | SendingPausedError["details"]) {
    super(message);
  }
}

/** Checked before a broadcast is stored, so a blocked send leaves nothing behind. */
export async function requireMarketingSetup(orgId: string): Promise<{ senderName: string; postalAddress: string }> {
  if (!isEmailConfigured()) throw new CampaignSendError(EMAIL_NOT_CONFIGURED, 503);
  const [organization] = await db.select({ name: organizations.name, postalAddress: organizations.postalAddress })
    .from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!organization?.postalAddress?.trim()) throw new CampaignSendError(POSTAL_ADDRESS_REQUIRED, 409);
  try {
    await assertSendingAllowed(orgId);
  } catch (error) {
    if (error instanceof SendingPausedError) throw new CampaignSendError(error.message, error.status, error.details);
    throw error;
  }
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
  badge: string;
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
  const html = appendToBody(content, marketingFooter({ senderName: input.senderName, postalAddress: input.postalAddress, unsubscribeUrl }) + input.badge);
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

/** How long a request that a person waits for keeps sending before the queue takes over. */
const FOREGROUND_MS = 20_000;
/** Dispatch requests may run for 300 seconds. */
const BACKGROUND_MS = 240_000;
const HOLD_RETRY_MS = 15 * 60_000;
const STALE_SENDING_MS = 15 * 60_000;
const INSERT_CHUNK = 1_000;
const MAX_THROTTLES = 5;

type Campaign = typeof campaigns.$inferSelect;
type SendOptions = { background?: boolean };
export type SendResult = { success: boolean; alreadySent?: boolean; sent: number; failed: number; bounced: number; total: number; remaining: number };

async function loadCampaign(orgId: string, campaignId: string): Promise<Campaign> {
  const [campaign] = await db.select().from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId))).limit(1);
  if (!campaign) throw new CampaignSendError("Campaign not found", 404);
  return campaign;
}

/**
 * Starts a campaign, or carries on with one that is still going out. Everyone
 * who should get it is written down first, so any later request can continue.
 */
export async function sendCampaign(orgId: string, campaignId: string, options: SendOptions = {}): Promise<SendResult> {
  if (!isEmailConfigured()) throw new CampaignSendError(EMAIL_NOT_CONFIGURED, 503);
  const deadline = Date.now() + (options.background ? BACKGROUND_MS : FOREGROUND_MS);
  const campaign = await loadCampaign(orgId, campaignId);
  if (campaign.type !== "email") throw new CampaignSendError("This campaign channel has no verified delivery connector", 409);
  if (campaign.status === "sent") {
    const stats = (campaign.stats ?? {}) as Record<string, number>;
    const sent = Number(stats.sent ?? 0), failed = Number(stats.failed ?? 0);
    return { success: true, alreadySent: true, sent, failed, bounced: Number(stats.bounced ?? 0), total: sent, remaining: 0 };
  }
  if (campaign.status !== "sending") {
    if (!SENDABLE.has(campaign.status ?? "")) throw new CampaignSendError("Campaign is not in a sendable state", 400);
    await queueCampaign(orgId, campaign);
  }
  return sendQueued(orgId, campaignId, deadline);
}

async function selectRecipients(orgId: string, campaign: Campaign): Promise<Recipient[]> {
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

  return recipients;
}

async function queueCampaign(orgId: string, campaign: Campaign): Promise<void> {
  const recipients = await selectRecipients(orgId, campaign);
  await requireMarketingSetup(orgId);
  if (!(await getAppConfig()).appUrl) throw new CampaignSendError("The public app address is not configured, so unsubscribe links cannot be built", 503);

  // A retry only pays for recipients that were not accepted the first time.
  const accepted = await db.select({ recipientHash: emailDeliveries.recipientHash }).from(emailDeliveries).where(and(
    eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, campaign.id), inArray(emailDeliveries.status, ALREADY_SENT),
  ));
  const acceptedHashes = new Set(accepted.map((row) => row.recipientHash));
  const waiting = recipients
    .map((recipient) => ({ contactId: recipient.id, recipientHash: recipientTrackingId(recipient.email) }))
    .filter((recipient) => !acceptedHashes.has(recipient.recipientHash));
  if (waiting.length > sesPerSecond() * (FOREGROUND_MS / 1_000) && !isQStashConfigured()) {
    throw new CampaignSendError("This list is too large to send until background sending is set up. Ask your administrator to connect QStash.", 503);
  }

  let reservation: Awaited<ReturnType<typeof reserveEmails>>;
  try {
    reservation = await reserveEmails(orgId, waiting.length);
  } catch (error) {
    if (error instanceof PlanLimitError) throw new CampaignSendError(error.message, error.status, error.details);
    throw error;
  }
  try {
    await db.transaction(async (tx) => {
      const settings = { ...((campaign.settings ?? {}) as Record<string, unknown>), emailPeriods: reservation.periods };
      const [claimed] = await tx.update(campaigns).set({ status: "sending", settings, sentAt: new Date(), updatedAt: new Date() }).where(and(
        eq(campaigns.id, campaign.id), eq(campaigns.organizationId, orgId), inArray(campaigns.status, ["draft", "scheduled"]),
      )).returning({ id: campaigns.id });
      if (!claimed) throw new CampaignSendError("This campaign is already being sent", 409);
      for (let index = 0; index < waiting.length; index += INSERT_CHUNK) {
        await tx.insert(emailDeliveries).values(waiting.slice(index, index + INSERT_CHUNK).map((recipient) => ({
          organizationId: orgId, campaignId: campaign.id, ...recipient, provider: "ses", status: "pending",
          idempotencyKey: `campaign:${campaign.id}:recipient:${recipient.recipientHash}`,
        }))).onConflictDoUpdate({
          target: emailDeliveries.idempotencyKey,
          set: { status: "pending", provider: "ses", lastError: null, failedAt: null, updatedAt: new Date() },
        });
      }
    });
  } catch (error) {
    await reservation.release();
    throw error;
  }
}

type Claimed = { id: string; contactId: string | null; recipientHash: string };

/** Two requests can work on one campaign: each email is handed to only one of them. */
async function claimBatch(orgId: string, campaignId: string, size: number): Promise<Claimed[]> {
  const next = db.select({ id: emailDeliveries.id }).from(emailDeliveries)
    .where(and(eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, campaignId), eq(emailDeliveries.status, "pending")))
    .orderBy(emailDeliveries.createdAt).limit(size).for("update", { skipLocked: true });
  return db.update(emailDeliveries)
    .set({ status: "sending", attemptCount: sql`${emailDeliveries.attemptCount} + 1`, updatedAt: new Date() })
    .where(inArray(emailDeliveries.id, next))
    .returning({ id: emailDeliveries.id, contactId: emailDeliveries.contactId, recipientHash: emailDeliveries.recipientHash });
}

async function sendQueued(orgId: string, campaignId: string, deadline: number): Promise<SendResult> {
  const campaign = await loadCampaign(orgId, campaignId);
  const settings = (campaign.settings ?? {}) as Record<string, unknown>;
  const [organization] = await db.select({ name: organizations.name, postalAddress: organizations.postalAddress })
    .from(organizations).where(eq(organizations.id, orgId)).limit(1);
  const setup = { senderName: organization?.name ?? "", postalAddress: organization?.postalAddress?.trim() ?? "" };
  const [config, badge, sender] = await Promise.all([
    getAppConfig(), planBadge(orgId),
    resolveSender(orgId, { fromName: campaign.fromName || setup.senderName, fromEmail: campaign.fromEmail, replyTo: campaign.replyTo }),
  ]);
  const uploaded = new Map(normalizeUploadedRecipients(settings.uploadedRecipients).map((recipient) => [recipientTrackingId(recipient.email), recipient]));
  const mark = (id: string, values: Partial<typeof emailDeliveries.$inferInsert>) => db.update(emailDeliveries).set({ ...values, updatedAt: new Date() })
    .where(and(eq(emailDeliveries.id, id), eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.status, "sending")));

  // A request that stopped half way may already have handed these over, so they are not sent again.
  await db.update(emailDeliveries).set({ status: "failed", lastError: "Sending stopped before the result was known. Not sent again, to avoid a duplicate.", failedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, campaignId), eq(emailDeliveries.status, "sending"), lt(emailDeliveries.updatedAt, new Date(Date.now() - STALE_SENDING_MS))));

  let unused = 0, throttles = 0, held = false;
  const perSecond = sesPerSecond();
  while (!held && Date.now() < deadline) {
    if (await pausedReason(orgId)) { held = true; break; }
    const started = Date.now();
    const batch = await claimBatch(orgId, campaignId, perSecond);
    if (batch.length === 0) break;
    const contactIds = batch.map((row) => row.contactId).filter((id): id is string => Boolean(id));
    const [people, suppressed] = await Promise.all([
      contactIds.length ? db.select({ id: contacts.id, email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName })
        .from(contacts).where(and(eq(contacts.organizationId, orgId), inArray(contacts.id, contactIds))) : [],
      db.select({ recipientHash: emailSuppressions.recipientHash }).from(emailSuppressions).where(and(
        eq(emailSuppressions.organizationId, orgId), eq(emailSuppressions.channel, "email"), inArray(emailSuppressions.recipientHash, batch.map((row) => row.recipientHash)),
      )),
    ]);
    const contactById = new Map(people.map((person) => [person.id, person]));
    const stopped = new Set(suppressed.map((row) => row.recipientHash));
    let throttled = false;

    await Promise.all(batch.map(async (delivery) => {
      const person = delivery.contactId ? contactById.get(delivery.contactId) : uploaded.get(delivery.recipientHash);
      const email = person?.email?.toLowerCase();
      // Someone can unsubscribe, or their address can change, while a long campaign is going out.
      if (stopped.has(delivery.recipientHash) || !person || !email || recipientTrackingId(email) !== delivery.recipientHash) {
        unused += 1;
        await mark(delivery.id, { status: "suppressed", lastError: "This person unsubscribed or was removed before the email went out", failedAt: new Date() });
        return;
      }
      try {
        const unsubscribeUrl = campaignUnsubscribeUrl(config.appUrl, campaignId, delivery.id);
        const recipient: Recipient = { id: delivery.contactId, email, firstName: person.firstName, lastName: person.lastName, status: null, source: null, tags: [], score: null };
        const result = await sendWithSes({
          from: sender.from,
          ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
          to: email,
          subject: campaign.subject ?? campaign.name,
          html: buildEmailHtml({ campaign, recipient, unsubscribeUrl, appUrl: config.appUrl, badge, ...setup }),
          headers: unsubscribeHeaders(unsubscribeUrl, config.unsubscribeEmail || config.supportEmail),
          tags: { nxtgen_org_id: orgId, nxtgen_delivery_id: delivery.id },
        });
        await mark(delivery.id, { status: "accepted", providerMessageId: result.id, acceptedAt: new Date(), lastError: null });
      } catch (error) {
        const lastError = (error instanceof Error ? error.message : "Email provider request failed").slice(0, 2000);
        if (shouldHoldEmail(error)) {
          throttled = true;
          await mark(delivery.id, { status: "pending", lastError });
          return;
        }
        unused += 1;
        await mark(delivery.id, { status: "failed", lastError, failedAt: new Date() });
      }
    }));
    throttles = throttled ? throttles + 1 : 0;
    held = throttles >= MAX_THROTTLES;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 1_000 - (Date.now() - started))));
  }

  const periods = settings.emailPeriods as EmailPeriods | undefined;
  if (unused && periods) await releaseEmails(orgId, periods, unused);
  return finishRun(orgId, campaignId, held);
}

async function finishRun(orgId: string, campaignId: string, held: boolean): Promise<SendResult> {
  const { stats, waiting, inFlight, finished } = await db.transaction(async (tx) => {
    // The lock keeps delivery events from changing the totals while they are counted.
    const [campaign] = await tx.select({ status: campaigns.status, stats: campaigns.stats }).from(campaigns)
      .where(and(eq(campaigns.id, campaignId), eq(campaigns.organizationId, orgId))).for("update").limit(1);
    if (!campaign) throw new CampaignSendError("Campaign not found", 404);
    const rows = await tx.select({ status: emailDeliveries.status, total: count() }).from(emailDeliveries)
      .where(and(eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, campaignId))).groupBy(emailDeliveries.status);
    const totals = new Map<string, number>(rows.map((row) => [row.status, Number(row.total)]));
    const waiting = totals.get("pending") ?? 0, inFlight = totals.get("sending") ?? 0;
    totals.delete("sending");
    const stats = deliveryStatusTotals(totals, campaign.stats);
    const finished = campaign.status === "sending" && waiting + inFlight === 0;
    await tx.update(campaigns).set({ stats, updatedAt: new Date(), ...(finished ? { status: "sent" as const } : {}) }).where(eq(campaigns.id, campaignId));
    return { stats, waiting, inFlight, finished };
  });
  if (finished) await enqueueWebhookEvent(orgId, "campaign.sent", { campaignId, stats, occurredAt: new Date().toISOString() });
  if (waiting > 0) await requestContinuation(orgId, campaignId, held ? HOLD_RETRY_MS : 0);
  const remaining = waiting + inFlight;
  return { success: stats.failed === 0, sent: stats.sent, failed: stats.failed, bounced: stats.bounced, total: stats.sent + remaining, remaining };
}

/** Asks the queue to carry on. The daily cron picks up anything this misses. */
async function requestContinuation(orgId: string, campaignId: string, delayMs: number): Promise<void> {
  if (!isQStashConfigured()) return;
  try {
    const { appUrl } = await getAppConfig();
    await publishQStashMessage({
      destination: new URL(`/api/broadcasts/${campaignId}/dispatch`, appUrl).toString(),
      body: { organizationId: orgId },
      notBefore: new Date(Date.now() + delayMs),
    });
  } catch (error) {
    console.error("[campaign-send] could not queue the next part:", error instanceof Error ? error.message : error);
  }
}

/** Drops what has not gone out yet and gives the allowance back. */
export async function cancelWaitingEmails(orgId: string, campaignId: string): Promise<void> {
  const campaign = await loadCampaign(orgId, campaignId);
  const dropped = await db.delete(emailDeliveries).where(and(
    eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, campaignId), eq(emailDeliveries.status, "pending"),
  )).returning({ id: emailDeliveries.id });
  const periods = ((campaign.settings ?? {}) as { emailPeriods?: EmailPeriods }).emailPeriods;
  if (periods) await releaseEmails(orgId, periods, dropped.length);
}

/** Finds campaigns whose sending stopped, and starts them again. */
export async function resumeStalledCampaigns(deadline: number): Promise<number> {
  if (!isEmailConfigured()) return 0;
  const tenants = await db.select({ id: organizations.id }).from(organizations).where(isNull(organizations.sendingPausedAt));
  let resumed = 0;
  for (const tenant of tenants) {
    if (Date.now() >= deadline) break;
    await withTenantDatabase(tenant.id, async () => {
      const stalled = await db.select({ id: campaigns.id }).from(campaigns).where(and(
        eq(campaigns.organizationId, tenant.id), eq(campaigns.status, "sending"), lt(campaigns.updatedAt, new Date(Date.now() - 2 * HOLD_RETRY_MS)),
      ));
      for (const campaign of stalled) {
        if (isQStashConfigured()) await requestContinuation(tenant.id, campaign.id, 0);
        else await sendQueued(tenant.id, campaign.id, deadline);
        resumed += 1;
      }
    }).catch((error) => console.error("[campaign-send] resume failed:", error instanceof Error ? error.message : error));
  }
  return resumed;
}
