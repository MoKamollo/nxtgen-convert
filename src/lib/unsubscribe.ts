import { signTracking, verifyTracking } from "@/lib/email-tracking";

const DESTINATION = "unsubscribe";
const CONTACT_DESTINATION = "unsubscribe-contact";

export function signUnsubscribe(campaignId: string, deliveryId: string): string {
  return signTracking(campaignId, deliveryId, DESTINATION);
}

export function verifyUnsubscribe(campaignId: string, deliveryId: string, signature: string): boolean {
  return verifyTracking(campaignId, deliveryId, DESTINATION, signature);
}

/** For marketing email that has no campaign delivery record, such as workflow messages. */
export function verifyContactUnsubscribe(organizationId: string, contactId: string, signature: string): boolean {
  return verifyTracking(organizationId, contactId, CONTACT_DESTINATION, signature);
}

export function campaignUnsubscribeUrl(appUrl: string, campaignId: string, deliveryId: string): string {
  return `${appUrl}/api/unsubscribe?c=${campaignId}&d=${deliveryId}&t=${encodeURIComponent(signUnsubscribe(campaignId, deliveryId))}`;
}

export function contactUnsubscribeUrl(appUrl: string, organizationId: string, contactId: string): string {
  return `${appUrl}/api/unsubscribe?o=${organizationId}&k=${contactId}&t=${encodeURIComponent(signTracking(organizationId, contactId, CONTACT_DESTINATION))}`;
}
