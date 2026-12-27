import { CreateEmailIdentityCommand, DeleteEmailIdentityCommand, GetEmailIdentityCommand, type DkimAttributes } from "@aws-sdk/client-sesv2";
import { sesClient } from "@/lib/ses";

export type DnsRecord = { record: string; type: string; name: string; value: string; ttl?: string; priority?: number; status?: string };
export type ProviderDomain = { id: string; status: "verified" | "pending" | "failed"; records: DnsRecord[] };

export class DomainTakenError extends Error {
  constructor() { super("This domain is already used by another workspace"); this.name = "DomainTakenError"; }
}

function shape(domain: string, dkim: DkimAttributes | undefined, ready: boolean): ProviderDomain {
  const verified = ready && dkim?.Status === "SUCCESS";
  const zone = (dkim as { SigningHostedZone?: string } | undefined)?.SigningHostedZone || "dkim.amazonses.com";
  return {
    id: domain,
    status: verified ? "verified" : dkim?.Status === "FAILED" ? "failed" : "pending",
    records: [
      ...(dkim?.Tokens ?? []).map((token) => ({
        record: "DKIM", type: "CNAME", name: `${token}._domainkey.${domain}`, value: `${token}.${zone}`, status: verified ? "verified" : "pending",
      })),
      { record: "DMARC (skip if you already have one)", type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;" },
    ],
  };
}

export async function createProviderDomain(domain: string): Promise<ProviderDomain> {
  try {
    const result = await sesClient().send(new CreateEmailIdentityCommand({
      EmailIdentity: domain, ConfigurationSetName: process.env.SES_CONFIGURATION_SET!.trim(),
    }));
    return shape(domain, result.DkimAttributes, Boolean(result.VerifiedForSendingStatus));
  } catch (error) {
    if ((error as Error).name === "AlreadyExistsException") throw new DomainTakenError();
    throw error;
  }
}

/** Amazon keeps checking the DNS records by itself. This reads the latest result. */
export async function checkProviderDomain(domain: string): Promise<ProviderDomain> {
  const result = await sesClient().send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
  return shape(domain, result.DkimAttributes, Boolean(result.VerifiedForSendingStatus));
}

export async function removeProviderDomain(domain: string): Promise<void> {
  try {
    await sesClient().send(new DeleteEmailIdentityCommand({ EmailIdentity: domain }));
  } catch (error) {
    if ((error as Error).name !== "NotFoundException") throw error;
  }
}
