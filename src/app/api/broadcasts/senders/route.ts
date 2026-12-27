import { and, asc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { organizations, sendingDomains } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getEntitlements } from "@/lib/entitlements";
import { customerPlatformSender, isEmailConfigured, pausedReason, SendingPausedError } from "@/lib/mailer";
import { parseSender } from "@/lib/sender-address";

/** What the send forms need: who mail can come from, and what still blocks sending. */
async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const [platform, paused, { features }, domains, [organization]] = await Promise.all([
    customerPlatformSender(),
    pausedReason(orgId),
    getEntitlements(orgId),
    db.select({ domain: sendingDomains.domain, addresses: sendingDomains.addresses }).from(sendingDomains)
      .where(and(eq(sendingDomains.organizationId, orgId), eq(sendingDomains.status, "verified"), eq(sendingDomains.provider, "ses"))).orderBy(asc(sendingDomains.domain)),
    db.select({ name: organizations.name, postalAddress: organizations.postalAddress }).from(organizations).where(eq(organizations.id, orgId)).limit(1),
  ]);
  const usable = features.includes("sending_domain") ? domains : [];
  return NextResponse.json({
    pausedMessage: paused ? new SendingPausedError(paused).message : null,
    configured: isEmailConfigured(),
    hasPostalAddress: Boolean(organization?.postalAddress?.trim()),
    workspaceName: organization?.name ?? "",
    platformSender: parseSender(platform)?.email ?? null,
    verifiedDomains: usable.map((row) => row.domain),
    addresses: usable.flatMap((row) => row.addresses),
  });
}

export const GET = withApiGuard(GETHandler);
