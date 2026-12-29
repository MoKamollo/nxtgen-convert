import { and, eq, sql } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db, withTenantDatabase } from "@/db";
import { campaigns, contactConsents, contacts, emailDeliveries, emailSuppressions, emailTrackingEvents } from "@/db/schema";
import { recipientTrackingId } from "@/lib/email-tracking";
import { checkRateLimit } from "@/lib/rate-limit";
import { clientIp, hashSensitive } from "@/lib/request-security";
import { verifyContactUnsubscribe, verifyUnsubscribe } from "@/lib/unsubscribe";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Outcome = { message: string; status: number };
const INVALID: Outcome = { message: "This unsubscribe link is invalid or expired.", status: 403 };

type Target = { organizationId: string; contactId: string | null; recipientHash: string; campaignId: string | null; deliveryId: string | null };

function page({ message, status }: Outcome) {
  return new NextResponse(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email preferences</title></head>
<body style="margin:0;font-family:Inter,system-ui,sans-serif;background:#0a0f1e;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh">
<div style="text-align:center;max-width:440px;padding:40px"><h1 style="font-size:20px;font-weight:700;margin-bottom:8px">${message}</h1></div></body></html>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function findTarget(params: URLSearchParams): Promise<Target | null> {
  const token = params.get("t") ?? "";
  const campaignId = params.get("c") ?? "";
  const deliveryId = params.get("d") ?? "";
  if (campaignId || deliveryId) {
    if (!UUID_RE.test(campaignId) || !UUID_RE.test(deliveryId) || !verifyUnsubscribe(campaignId, deliveryId, token)) return null;
    const [delivery] = await db.select({
      organizationId: emailDeliveries.organizationId,
      contactId: emailDeliveries.contactId,
      recipientHash: emailDeliveries.recipientHash,
    }).from(emailDeliveries).innerJoin(campaigns, and(
      eq(campaigns.id, emailDeliveries.campaignId),
      eq(campaigns.organizationId, emailDeliveries.organizationId),
    )).where(and(eq(emailDeliveries.id, deliveryId), eq(emailDeliveries.campaignId, campaignId))).limit(1);
    return delivery ? { ...delivery, campaignId, deliveryId } : null;
  }

  const organizationId = params.get("o") ?? "";
  const contactId = params.get("k") ?? "";
  if (!UUID_RE.test(organizationId) || !UUID_RE.test(contactId) || !verifyContactUnsubscribe(organizationId, contactId, token)) return null;
  const [contact] = await withTenantDatabase(organizationId, () => db.select({ email: contacts.email }).from(contacts)
    .where(and(eq(contacts.id, contactId), eq(contacts.organizationId, organizationId))).limit(1));
  return contact?.email ? { organizationId, contactId, recipientHash: recipientTrackingId(contact.email), campaignId: null, deliveryId: null } : null;
}

async function unsubscribe(request: NextRequest, source: "unsubscribe_link" | "one_click"): Promise<Outcome> {
  const target = await findTarget(request.nextUrl.searchParams);
  if (!target) {
    // Mail providers post one-click requests from shared servers, so only invalid links count towards the limit.
    const rate = await checkRateLimit(clientIp(request), "email.unsubscribe", 60, 60 * 60);
    return rate.allowed ? INVALID : { message: "Too many requests. Try again later.", status: 429 };
  }

  await withTenantDatabase(target.organizationId, () => db.transaction(async (tx) => {
    await tx.insert(emailSuppressions).values({
      organizationId: target.organizationId,
      recipientHash: target.recipientHash,
      channel: "email",
      reason: "unsubscribe",
      source: "recipient",
    }).onConflictDoNothing();

    if (target.contactId) {
      await tx.insert(contactConsents).values({
        organizationId: target.organizationId,
        contactId: target.contactId,
        channel: "email",
        purpose: "marketing",
        status: "revoked",
        source,
        evidence: { campaignId: target.campaignId, deliveryId: target.deliveryId },
      });
      await tx.update(contacts).set({
        tags: sql`CASE WHEN 'unsubscribed' = ANY(COALESCE(${contacts.tags}, ARRAY[]::text[])) THEN COALESCE(${contacts.tags}, ARRAY[]::text[]) ELSE array_append(COALESCE(${contacts.tags}, ARRAY[]::text[]), 'unsubscribed') END`,
        updatedAt: new Date(),
      }).where(and(eq(contacts.id, target.contactId), eq(contacts.organizationId, target.organizationId)));
    }

    if (target.campaignId) {
      const inserted = await tx.insert(emailTrackingEvents).values({
        organizationId: target.organizationId,
        campaignId: target.campaignId,
        recipientHash: target.recipientHash,
        eventType: "unsubscribe",
        targetHash: "",
        userAgentHash: hashSensitive(request.headers.get("user-agent") ?? "unknown"),
        ipHash: hashSensitive(clientIp(request)),
      }).onConflictDoNothing().returning({ id: emailTrackingEvents.id });
      if (inserted.length > 0) {
        await tx.execute(sql`UPDATE campaigns SET stats = jsonb_set(COALESCE(stats, '{}'::jsonb), '{unsubscribed}', to_jsonb(COALESCE((stats->>'unsubscribed')::int, 0) + 1), true) WHERE id = ${target.campaignId} AND organization_id = ${target.organizationId}`);
      }
    }
  }));
  return { message: "You have been unsubscribed.", status: 200 };
}

export async function GET(request: NextRequest) {
  return page(await unsubscribe(request, "unsubscribe_link"));
}

/** RFC 8058. Mail clients post here without cookies, so the signed link is the proof. */
export async function POST(request: NextRequest) {
  const body = (await request.text()).slice(0, 2_000);
  if (!/List-Unsubscribe=One-Click|name="List-Unsubscribe"\s+One-Click/i.test(body)) {
    return NextResponse.json({ error: "Expected List-Unsubscribe=One-Click" }, { status: 400 });
  }
  const outcome = await unsubscribe(request, "one_click");
  return new NextResponse(outcome.message, { status: outcome.status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
