import { and, asc, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { organizations, sendingDomains } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { isEmailConfigured } from "@/lib/mailer";
import { parseSender } from "@/lib/sender-address";

/** What the send forms need: who mail can come from, and what still blocks sending. */
async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const [config, domains, [organization]] = await Promise.all([
    getAppConfig(),
    db.select({ domain: sendingDomains.domain, addresses: sendingDomains.addresses }).from(sendingDomains)
      .where(and(eq(sendingDomains.organizationId, orgId), eq(sendingDomains.status, "verified"))).orderBy(asc(sendingDomains.domain)),
    db.select({ name: organizations.name, postalAddress: organizations.postalAddress }).from(organizations).where(eq(organizations.id, orgId)).limit(1),
  ]);
  return NextResponse.json({
    configured: isEmailConfigured(),
    hasPostalAddress: Boolean(organization?.postalAddress?.trim()),
    workspaceName: organization?.name ?? "",
    platformSender: parseSender(config.defaultSender)?.email ?? null,
    verifiedDomains: domains.map((row) => row.domain),
    addresses: domains.flatMap((row) => row.addresses),
  });
}

export const GET = withApiGuard(GETHandler);
