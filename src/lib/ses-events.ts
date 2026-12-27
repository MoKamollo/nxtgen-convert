import type { EmailEvent } from "@/lib/email-events";

type Recipient = { emailAddress?: string; diagnosticCode?: string };
type SesPayload = {
  eventType?: string;
  mail?: { messageId?: string; timestamp?: string; destination?: string[]; tags?: Record<string, string[]> };
  bounce?: { bounceType?: string; bouncedRecipients?: Recipient[]; timestamp?: string };
  complaint?: { complainedRecipients?: Recipient[]; complaintFeedbackType?: string; timestamp?: string };
  delivery?: { timestamp?: string };
  deliveryDelay?: { delayType?: string; timestamp?: string };
  reject?: { reason?: string };
  failure?: { errorMessage?: string };
};

const addresses = (rows: Recipient[] | undefined) => (rows ?? []).map((row) => row.emailAddress ?? "").filter(Boolean);

/** Reads one SES event. Null when it is not one we use or did not come from this app. */
export function readSesEvent(eventId: string, raw: string): { organizationId: string; event: EmailEvent } | null {
  let payload: SesPayload;
  try { payload = JSON.parse(raw) as SesPayload; } catch { return null; }
  const tag = (name: string) => payload.mail?.tags?.[name]?.[0] ?? null;
  const organizationId = tag("nxtgen_org_id");
  if (!organizationId) return null;

  let details: Pick<EmailEvent, "type" | "status" | "error"> & { recipients?: string[]; time?: string };
  switch (payload.eventType) {
    case "Send": details = { type: "ses.send", status: "accepted", error: null }; break;
    case "Delivery": details = { type: "ses.delivery", status: "delivered", error: null, time: payload.delivery?.timestamp }; break;
    case "DeliveryDelay": details = { type: "ses.delay", status: "delayed", error: payload.deliveryDelay?.delayType ?? null, time: payload.deliveryDelay?.timestamp }; break;
    case "Reject": details = { type: "ses.reject", status: "failed", error: payload.reject?.reason ?? "Rejected by Amazon SES" }; break;
    case "Rendering Failure": details = { type: "ses.rendering_failure", status: "failed", error: payload.failure?.errorMessage ?? null }; break;
    case "Complaint": details = { type: "ses.complaint", status: "complained", error: payload.complaint?.complaintFeedbackType ?? null, recipients: addresses(payload.complaint?.complainedRecipients), time: payload.complaint?.timestamp }; break;
    case "Bounce": {
      const permanent = payload.bounce?.bounceType === "Permanent";
      const error = payload.bounce?.bouncedRecipients?.[0]?.diagnosticCode ?? payload.bounce?.bounceType ?? null;
      // A full mailbox is not a bad address, so it neither blocks the contact nor counts against the sender.
      details = permanent
        ? { type: "ses.bounce", status: "bounced", error, recipients: addresses(payload.bounce?.bouncedRecipients), time: payload.bounce?.timestamp }
        : { type: "ses.bounce_temporary", status: "failed", error, time: payload.bounce?.timestamp };
      break;
    }
    default: return null;
  }
  const at = new Date(details.time ?? payload.mail?.timestamp ?? "");
  return {
    organizationId,
    event: {
      provider: "ses", eventId, type: details.type, status: details.status, error: details.error?.slice(0, 2000) ?? null,
      deliveryId: tag("nxtgen_delivery_id"), recipients: details.recipients ?? payload.mail?.destination ?? [],
      messageId: payload.mail?.messageId ?? null, at: Number.isNaN(at.getTime()) ? new Date() : at,
    },
  };
}
