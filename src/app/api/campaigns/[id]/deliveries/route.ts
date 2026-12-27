import { and, count, desc, eq, inArray } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { campaigns, contacts, emailDeliveries } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";

const PROBLEMS = ["bounced", "complained", "failed", "suppressed"];
const UUID_RE = /^[0-9a-f-]{36}$/i;

async function GETHandler(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const orgId = request.headers.get("x-tenant-id")!;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  const [campaign] = await db.select({ id: campaigns.id, name: campaigns.name }).from(campaigns)
    .where(and(eq(campaigns.id, id), eq(campaigns.organizationId, orgId))).limit(1);
  if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });

  const ofCampaign = and(eq(emailDeliveries.organizationId, orgId), eq(emailDeliveries.campaignId, id));
  const problemsOnly = request.nextUrl.searchParams.get("filter") === "problems";
  const page = Math.max(1, Number.parseInt(request.nextUrl.searchParams.get("page") ?? "1", 10) || 1);
  const [totals, rows] = await Promise.all([
    db.select({ status: emailDeliveries.status, total: count() }).from(emailDeliveries).where(ofCampaign).groupBy(emailDeliveries.status),
    db.select({
      id: emailDeliveries.id, status: emailDeliveries.status, error: emailDeliveries.lastError,
      acceptedAt: emailDeliveries.acceptedAt, deliveredAt: emailDeliveries.deliveredAt, failedAt: emailDeliveries.failedAt, updatedAt: emailDeliveries.updatedAt,
      email: contacts.email, firstName: contacts.firstName, lastName: contacts.lastName,
    }).from(emailDeliveries)
      .leftJoin(contacts, and(eq(contacts.id, emailDeliveries.contactId), eq(contacts.organizationId, orgId)))
      .where(problemsOnly ? and(ofCampaign, inArray(emailDeliveries.status, PROBLEMS)) : ofCampaign)
      .orderBy(desc(emailDeliveries.updatedAt)).limit(50).offset((page - 1) * 50),
  ]);
  const summary = Object.fromEntries(totals.map((row) => [row.status, Number(row.total)]));
  const total = problemsOnly ? PROBLEMS.reduce((sum, status) => sum + (summary[status] ?? 0), 0) : Object.values(summary).reduce((sum, value) => sum + value, 0);
  return NextResponse.json({ data: rows, campaign, summary, page, total, hasMore: page * 50 < total });
}

export const GET = withApiGuard(GETHandler);
