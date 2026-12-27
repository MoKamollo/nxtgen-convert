import { asc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { sendingDomains } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { EMAIL_NOT_CONFIGURED, isEmailConfigured } from "@/lib/mailer";
import { emailDomain, normalizeDomain, parseSender } from "@/lib/sender-address";
import { createProviderDomain, removeProviderDomain } from "@/lib/sending-domains";

const MAX_DOMAINS = 10;

async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const data = await db.select({
    id: sendingDomains.id, domain: sendingDomains.domain, status: sendingDomains.status, dnsRecords: sendingDomains.dnsRecords,
    addresses: sendingDomains.addresses, verifiedAt: sendingDomains.verifiedAt, lastCheckedAt: sendingDomains.lastCheckedAt,
  }).from(sendingDomains).where(eq(sendingDomains.organizationId, orgId)).orderBy(asc(sendingDomains.domain));
  return NextResponse.json({ data, configured: isEmailConfigured(), platformSender: parseSender((await getAppConfig()).defaultSender)?.email ?? null });
}

async function POSTHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  if (!isEmailConfigured()) return NextResponse.json({ error: EMAIL_NOT_CONFIGURED }, { status: 503 });
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const domain = normalizeDomain(body.domain);
  if (!domain) return NextResponse.json({ error: "Enter a domain such as example.com" }, { status: 400 });

  // The platform's own sending domain is shared by every workspace, so no workspace may claim it.
  const platform = parseSender((await getAppConfig()).defaultSender);
  const platformDomain = platform ? emailDomain(platform.email) : "";
  if (platformDomain && (domain === platformDomain || domain.endsWith(`.${platformDomain}`) || platformDomain.endsWith(`.${domain}`))) {
    return NextResponse.json({ error: "This domain cannot be added" }, { status: 409 });
  }
  const existing = await db.select({ domain: sendingDomains.domain }).from(sendingDomains).where(eq(sendingDomains.organizationId, orgId));
  if (existing.some((row) => row.domain === domain)) return NextResponse.json({ error: "This domain is already added" }, { status: 409 });
  if (existing.length >= MAX_DOMAINS) return NextResponse.json({ error: `A workspace can have up to ${MAX_DOMAINS} sending domains` }, { status: 409 });

  let created;
  try {
    created = await createProviderDomain(domain);
  } catch (error) {
    return NextResponse.json({ error: `The email provider did not accept this domain: ${error instanceof Error ? error.message : "unknown error"}` }, { status: 502 });
  }
  const [row] = await db.insert(sendingDomains).values({
    organizationId: orgId,
    domain,
    providerDomainId: created.id,
    status: created.status === "verified" ? "verified" : "pending",
    verifiedAt: created.status === "verified" ? new Date() : null,
    dnsRecords: created.records,
    createdByUserId: request.headers.get("x-user-id"),
  }).onConflictDoNothing().returning();
  if (!row) {
    await removeProviderDomain(created.id).catch((error) => console.error("[sending-domains] cleanup failed", error));
    return NextResponse.json({ error: "This domain is already used by another workspace" }, { status: 409 });
  }
  return NextResponse.json({ data: row }, { status: 201 });
}

export const GET = withApiGuard(GETHandler);
export const POST = withApiGuard(POSTHandler);
