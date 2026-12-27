export const EMAIL_PATTERN = /^[^\s@<>"(),:;\\[\]]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const DOMAIN_PATTERN = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeDomain(value: unknown): string | null {
  const domain = String(value ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  return DOMAIN_PATTERN.test(domain) ? domain : null;
}

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

export function parseSender(value: string): { name: string; email: string } | null {
  const match = value.trim().match(/^(?:"?([^"<]*?)"?\s*)?<([^<>]+)>$/);
  const email = (match ? match[2] : value).trim();
  return EMAIL_PATTERN.test(email) ? { name: (match?.[1] ?? "").trim(), email } : null;
}

/** Quotes and strips the display name so it cannot add a header or a second address. */
export function formatSender(name: string, email: string): string {
  const safe = name.replace(/[\r\n\t"\\<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return safe ? `"${safe}" <${email}>` : email;
}

export type ResolvedSender = { from: string; replyTo?: string; mode: "verified" | "platform" };

export function chooseSender(input: {
  platformSender: string;
  verifiedDomains: string[];
  fromName?: string | null;
  fromEmail?: string | null;
  replyTo?: string | null;
}): ResolvedSender {
  const platform = parseSender(input.platformSender);
  const fromEmail = input.fromEmail?.trim().toLowerCase() || null;
  const validFrom = fromEmail && EMAIL_PATTERN.test(fromEmail) ? fromEmail : null;
  const replyTo = input.replyTo?.trim() && EMAIL_PATTERN.test(input.replyTo.trim()) ? input.replyTo.trim() : undefined;
  if (validFrom && input.verifiedDomains.includes(emailDomain(validFrom))) {
    return { from: formatSender(input.fromName ?? "", validFrom), ...(replyTo ? { replyTo } : {}), mode: "verified" };
  }
  if (!platform) throw new Error("The platform sender address is not configured");
  const reply = replyTo ?? validFrom ?? undefined;
  return { from: formatSender(input.fromName?.trim() || platform.name, platform.email), ...(reply ? { replyTo: reply } : {}), mode: "platform" };
}
