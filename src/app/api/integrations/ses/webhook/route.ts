import { NextRequest, NextResponse } from "next/server";
import { withTenantDatabase } from "@/db";
import { applyEmailEvent } from "@/lib/email-events";
import { isUuid } from "@/lib/resend-webhook";
import { readSesEvent } from "@/lib/ses-events";
import { amazonSnsUrl, verifySnsMessage, type SnsMessage } from "@/lib/sns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Amazon SNS posts SES bounces, complaints and deliveries here. */
export async function POST(request: NextRequest) {
  const topicArn = process.env.SES_SNS_TOPIC_ARN?.trim();
  if (!topicArn) return NextResponse.json({ error: "Amazon SES events are not configured" }, { status: 503 });

  let message: SnsMessage;
  try { message = JSON.parse(await request.text()) as SnsMessage; } catch { return NextResponse.json({ error: "Invalid message" }, { status: 400 }); }
  const valid = await verifySnsMessage(message, topicArn).catch((error) => {
    console.error("[ses-webhook] signature check failed:", error instanceof Error ? error.message : error);
    return false;
  });
  if (!valid) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  if (message.Type === "SubscriptionConfirmation") {
    const url = amazonSnsUrl(message.SubscribeURL);
    if (!url) return NextResponse.json({ error: "Invalid confirmation address" }, { status: 400 });
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    return response.ok ? new NextResponse(null, { status: 204 }) : NextResponse.json({ error: "Subscription could not be confirmed" }, { status: 502 });
  }
  if (message.Type !== "Notification") return new NextResponse(null, { status: 204 });

  const parsed = readSesEvent(message.MessageId ?? "", message.Message ?? "");
  if (!parsed || !isUuid(parsed.organizationId) || (parsed.event.deliveryId && !isUuid(parsed.event.deliveryId))) return new NextResponse(null, { status: 204 });
  try {
    const result = await withTenantDatabase(parsed.organizationId, () => applyEmailEvent(parsed.organizationId, parsed.event));
    // An error answer asks Amazon to deliver the event again.
    return result === "not_ready" ? NextResponse.json({ error: "Delivery record is not ready" }, { status: 409 }) : new NextResponse(null, { status: 204 });
  } catch (error) {
    console.error("[ses-webhook]", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
