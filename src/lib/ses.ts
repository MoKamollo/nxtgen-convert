import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";

/**
 * Amazon SES carries every email a customer sends. The settings come only from
 * environment variables. All five are needed: without the event settings,
 * bounces and complaints would go unseen.
 */
const REQUIRED = ["SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY", "SES_CONFIGURATION_SET", "SES_SNS_TOPIC_ARN"] as const;
const DEFAULT_PER_SECOND = 14;

export function missingSesSettings(): string[] {
  return REQUIRED.filter((name) => !process.env[name]?.trim());
}

export function isSesConfigured(): boolean {
  return missingSesSettings().length === 0;
}

/** Amazon sets this per account. A higher number than the account allows only causes retries. */
export function sesPerSecond(): number {
  const value = Number(process.env.SES_MAX_PER_SECOND);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 500) : DEFAULT_PER_SECOND;
}

let cached: { client: SESv2Client; key: string } | null = null;
export function sesClient(): SESv2Client {
  const missing = missingSesSettings();
  if (missing.length) throw new Error(`Amazon SES is not configured: ${missing.join(", ")}`);
  const region = process.env.SES_REGION!.trim(), accessKeyId = process.env.SES_ACCESS_KEY_ID!.trim();
  const endpoint = process.env.SES_ENDPOINT?.trim() || undefined;
  const key = `${region}|${accessKeyId}|${endpoint ?? ""}`;
  if (cached?.key !== key) {
    cached = { key, client: new SESv2Client({
      region, endpoint, maxAttempts: 1,
      credentials: { accessKeyId, secretAccessKey: process.env.SES_SECRET_ACCESS_KEY!.trim() },
    }) };
  }
  return cached.client;
}

export type SesEmail = {
  from: string;
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  headers?: Record<string, string>;
  tags: Record<string, string>;
};

export async function sendWithSes(email: SesEmail): Promise<{ id: string | null }> {
  const result = await sesClient().send(new SendEmailCommand({
    FromEmailAddress: email.from,
    Destination: { ToAddresses: [email.to] },
    ...(email.replyTo ? { ReplyToAddresses: [email.replyTo] } : {}),
    ConfigurationSetName: process.env.SES_CONFIGURATION_SET!.trim(),
    EmailTags: Object.entries(email.tags).map(([Name, Value]) => ({ Name, Value })),
    Content: { Simple: {
      Subject: { Data: email.subject, Charset: "UTF-8" },
      Body: { Html: { Data: email.html, Charset: "UTF-8" } },
      Headers: Object.entries(email.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
    } },
  }));
  return { id: result.MessageId ?? null };
}

const HOLD = new Set([
  "TooManyRequestsException", "ThrottlingException", "Throttling", "LimitExceededException", "SendingPausedException", "AccountSuspendedException",
  "UnrecognizedClientException", "InvalidClientTokenId", "SignatureDoesNotMatch", "AccessDeniedException", "ExpiredTokenException",
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN",
]);

/**
 * True when Amazon certainly did not take the email and the cause is not the
 * recipient, so the email can wait and go out later. A timeout is not in this
 * list: the email may have left, and sending it twice is worse.
 */
export function shouldHoldEmail(error: unknown): boolean {
  const value = error as { name?: string; code?: string } | null;
  return HOLD.has(value?.name ?? "") || HOLD.has(value?.code ?? "");
}
