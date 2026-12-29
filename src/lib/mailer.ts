import { and, eq } from "drizzle-orm";
import { Resend } from "resend";
import { db } from "@/db";
import { organizations, sendingDomains } from "@/db/schema";
import { getAppConfig } from "@/lib/app-config";
import { getEntitlements, reserveEmails } from "@/lib/entitlements";
import { appendToBody, sentWithBadge } from "@/lib/marketing-email";
import { chooseSender, type ResolvedSender } from "@/lib/sender-address";
import { isSesConfigured, sendWithSes } from "@/lib/ses";

/*
 * Two kinds of email. System email (invitations to a team) goes through Resend.
 * Everything a customer sends to their contacts goes through Amazon SES.
 */

export const EMAIL_NOT_CONFIGURED = "Email sending is not set up yet. Ask your administrator to connect Amazon SES, then try again.";
export const SYSTEM_EMAIL_NOT_CONFIGURED = "System email is not set up yet. Ask your administrator to connect Resend, then try again.";

const PAUSE_MESSAGES: Record<string, string> = {
  bounces: "Sending is paused because too many of your emails bounced. Contact support to switch it back on.",
  complaints: "Sending is paused because too many people marked your emails as spam. Contact support to switch it back on.",
};

export class SendingPausedError extends Error {
  readonly status = 403;
  readonly details = { code: "sending_paused" as const };
  constructor(reason: string | null) {
    super(PAUSE_MESSAGES[reason ?? ""] ?? "Sending is paused for this workspace. Contact support to switch it back on.");
    this.name = "SendingPausedError";
  }
}

export function isEmailConfigured(): boolean {
  return isSesConfigured();
}
export function isSystemEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export async function pausedReason(organizationId: string): Promise<string | null> {
  const [row] = await db.select({ at: organizations.sendingPausedAt, reason: organizations.sendingPauseReason })
    .from(organizations).where(eq(organizations.id, organizationId)).limit(1);
  return row?.at ? row.reason ?? "other" : null;
}

export async function assertSendingAllowed(organizationId: string): Promise<void> {
  const reason = await pausedReason(organizationId);
  if (reason) throw new SendingPausedError(reason);
}

/** Turns a send failure the customer can act on into a response body, or null. */
export function pausedResponse(error: unknown): { error: string; code: string } | null {
  return error instanceof SendingPausedError ? { error: error.message, code: error.details.code } : null;
}

export async function sendSystemEmail(email: { to: string; subject: string; html: string }): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error(SYSTEM_EMAIL_NOT_CONFIGURED);
  const { defaultSender } = await getAppConfig();
  const result = await new Resend(key).emails.send({ from: chooseSender({ platformSender: defaultSender, verifiedDomains: [] }).from, ...email });
  if (result.error) throw new Error(result.error.message || "Email provider rejected the message");
}

/** One email to one contact: checks the pause, takes allowance, adds the plan's badge, sends. */
export async function sendCustomerEmail(organizationId: string, email: {
  from: string; to: string; subject: string; html: string; replyTo?: string; headers?: Record<string, string>;
}): Promise<{ id: string | null }> {
  if (!isEmailConfigured()) throw new Error(EMAIL_NOT_CONFIGURED);
  await assertSendingAllowed(organizationId);
  const badge = await planBadge(organizationId);
  const reservation = await reserveEmails(organizationId, 1);
  try {
    return await sendWithSes({ ...email, html: badge ? appendToBody(email.html, badge) : email.html, tags: { nxtgen_org_id: organizationId } });
  } catch (error) {
    await reservation.release();
    throw error;
  }
}

export async function planBadge(organizationId: string): Promise<string> {
  const { plan } = await getEntitlements(organizationId);
  if (!plan?.emailBadge) return "";
  const config = await getAppConfig();
  return config.brandName ? sentWithBadge(config.brandName, config.marketingUrl) : "";
}

/** The shared address customers send from until they verify a domain. */
export async function customerPlatformSender(): Promise<string> {
  return process.env.SES_FROM?.trim() || (await getAppConfig()).defaultSender;
}

/** Every customer email goes through here, so no route can send from an unverified domain. */
export async function resolveSender(organizationId: string, input: { fromName?: string | null; fromEmail?: string | null; replyTo?: string | null } = {}): Promise<ResolvedSender> {
  const [platformSender, { features }, domains] = await Promise.all([
    customerPlatformSender(),
    getEntitlements(organizationId),
    db.select({ domain: sendingDomains.domain }).from(sendingDomains)
      .where(and(eq(sendingDomains.organizationId, organizationId), eq(sendingDomains.status, "verified"), eq(sendingDomains.provider, "ses"))),
  ]);
  return chooseSender({ platformSender, verifiedDomains: features.includes("sending_domain") ? domains.map((row) => row.domain) : [], ...input });
}
