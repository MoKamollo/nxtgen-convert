import { createVerify, X509Certificate } from "node:crypto";

export type SnsMessage = Record<string, string | undefined>;

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;
const FIELDS: Record<string, string[]> = {
  Notification: ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"],
  SubscriptionConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
  UnsubscribeConfirmation: ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"],
};
const MAX_AGE_MS = 24 * 60 * 60_000;

/** Only Amazon's own addresses may be called with data from a request. */
export function amazonSnsUrl(value: string | undefined): URL | null {
  try {
    const url = new URL(value ?? "");
    return url.protocol === "https:" && !url.port && !url.username && SNS_HOST.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

export function snsTextToSign(message: SnsMessage): string | null {
  const fields = FIELDS[message.Type ?? ""];
  return fields ? fields.filter((name) => typeof message[name] === "string").map((name) => `${name}\n${message[name]}\n`).join("") : null;
}

const certificates = new Map<string, string>();
async function loadCertificate(url: URL): Promise<string> {
  const known = certificates.get(url.href);
  if (known) return known;
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error("Signing certificate could not be loaded");
  const pem = await response.text();
  certificates.set(url.href, pem);
  return pem;
}

export async function verifySnsMessage(message: SnsMessage, topicArn: string, load = loadCertificate, now = Date.now()): Promise<boolean> {
  const url = amazonSnsUrl(message.SigningCertURL);
  const text = snsTextToSign(message);
  const algorithm = message.SignatureVersion === "2" ? "RSA-SHA256" : message.SignatureVersion === "1" ? "RSA-SHA1" : null;
  if (!url || !url.pathname.endsWith(".pem") || !text || !algorithm || !message.Signature || message.TopicArn !== topicArn) return false;
  const sent = Date.parse(message.Timestamp ?? "");
  if (Number.isNaN(sent) || Math.abs(now - sent) > MAX_AGE_MS) return false;
  const certificate = new X509Certificate(await load(url));
  if (now < Date.parse(certificate.validFrom) || now > Date.parse(certificate.validTo)) return false;
  return createVerify(algorithm).update(text).verify(certificate.publicKey, message.Signature, "base64");
}
