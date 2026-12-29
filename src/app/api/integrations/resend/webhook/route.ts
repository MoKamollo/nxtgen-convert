import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { db, withTenantDatabase } from "@/db";
import { emailDeliveries } from "@/db/schema";
import { applyEmailEvent } from "@/lib/email-events";
import {
  isUuid,
  resendDeliveryId,
  resendEventStatus,
  resendEventTime,
  resendProviderError,
  SUPPORTED_RESEND_EMAIL_EVENTS,
  type ResendWebhookEvent,
  verifyResendWebhook,
} from "@/lib/resend-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function webhookHeaders(request: NextRequest) {
  return {
    id: request.headers.get("svix-id") ?? "",
    timestamp: request.headers.get("svix-timestamp") ?? "",
    signature: request.headers.get("svix-signature") ?? "",
  };
}

export async function POST(request: NextRequest) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const apiKey = process.env.RESEND_API_KEY;
  if (!secret || !apiKey) {
    return NextResponse.json({ error: "Resend webhook is not configured" }, { status: 503 });
  }

  const rawBody = await request.text();
  const headers = webhookHeaders(request);
  if (!headers.id || !headers.timestamp || !headers.signature) {
    return NextResponse.json({ error: "Webhook signature headers are required" }, { status: 400 });
  }

  let event: ResendWebhookEvent;
  try {
    const resend = new Resend(apiKey);
    event = verifyResendWebhook(resend, rawBody, headers, secret);
  } catch {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  const type = String(event.type ?? "");
  if (!SUPPORTED_RESEND_EMAIL_EVENTS.has(type)) {
    return new NextResponse(null, { status: 204 });
  }

  const deliveryId = resendDeliveryId(event);
  if (!deliveryId) {
    // The account may also send invitations, tests, or operational email. Those
    // messages are intentionally outside the campaign delivery ledger.
    return new NextResponse(null, { status: 204 });
  }
  if (!isUuid(deliveryId)) {
    return NextResponse.json({ error: "Invalid delivery reference" }, { status: 400 });
  }

  const [resolved] = await db.select({
    id: emailDeliveries.id,
    organizationId: emailDeliveries.organizationId,
  }).from(emailDeliveries)
    .where(eq(emailDeliveries.id, deliveryId))
    .limit(1);
  if (!resolved) {
    // A provider event can race the database update after send acceptance. A
    // non-2xx response asks Resend to retry instead of discarding the event.
    return NextResponse.json({ error: "Delivery record is not ready" }, { status: 409 });
  }

  try {
    await withTenantDatabase(resolved.organizationId, () => applyEmailEvent(resolved.organizationId, {
      provider: "resend",
      eventId: headers.id,
      type,
      status: resendEventStatus(type),
      deliveryId: resolved.id,
      recipients: [],
      messageId: event.data?.email_id ?? null,
      error: resendProviderError(event),
      at: resendEventTime(event),
    }));
    return new NextResponse(null, { status: 204 });
  } catch {
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
