import { and, eq } from "drizzle-orm";
import { Resend } from "resend";
import { db } from "@/db";
import { sendingDomains } from "@/db/schema";
import { getAppConfig } from "@/lib/app-config";
import { chooseSender, type ResolvedSender } from "@/lib/sender-address";

export const EMAIL_NOT_CONFIGURED = "Email sending is not set up yet. Ask your administrator to connect Resend, then try again.";

export class EmailNotConfiguredError extends Error {
  readonly status = 503;
  constructor() { super(EMAIL_NOT_CONFIGURED); this.name = "EmailNotConfiguredError"; }
}

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}

export function resendClient(): Resend {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new EmailNotConfiguredError();
  return new Resend(key);
}

export type OutgoingEmail = {
  from: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  headers?: Record<string, string>;
  tags?: Array<{ name: string; value: string }>;
  idempotencyKey?: string;
};

export async function sendEmail(email: OutgoingEmail): Promise<{ id: string | null }> {
  const { idempotencyKey, ...message } = email;
  const result = await resendClient().emails.send(message, idempotencyKey ? { idempotencyKey } : undefined);
  if (result.error) throw new Error(result.error.message || "Email provider rejected the message");
  return { id: result.data?.id ?? null };
}

/** Every customer email goes through here, so no route can send from an unverified domain. */
export async function resolveSender(organizationId: string, input: { fromName?: string | null; fromEmail?: string | null; replyTo?: string | null } = {}): Promise<ResolvedSender> {
  const [config, domains] = await Promise.all([
    getAppConfig(),
    db.select({ domain: sendingDomains.domain }).from(sendingDomains)
      .where(and(eq(sendingDomains.organizationId, organizationId), eq(sendingDomains.status, "verified"))),
  ]);
  return chooseSender({ platformSender: config.defaultSender, verifiedDomains: domains.map((row) => row.domain), ...input });
}

export async function platformSender(): Promise<string> {
  return chooseSender({ platformSender: (await getAppConfig()).defaultSender, verifiedDomains: [] }).from;
}
