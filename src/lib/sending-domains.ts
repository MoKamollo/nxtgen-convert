import { resendClient } from "@/lib/mailer";

export type DnsRecord = { record: string; type: string; name: string; value: string; ttl?: string; priority?: number; status?: string };
export type ProviderDomain = { id: string; status: string; records: DnsRecord[] };

function shape(data: { id: string; status: string; records?: unknown }): ProviderDomain {
  const records = Array.isArray(data.records) ? data.records as Array<Record<string, unknown>> : [];
  return {
    id: data.id,
    status: data.status,
    records: records.map((record) => ({
      record: String(record.record ?? ""),
      type: String(record.type ?? ""),
      name: String(record.name ?? ""),
      value: String(record.value ?? ""),
      ...(record.ttl ? { ttl: String(record.ttl) } : {}),
      ...(typeof record.priority === "number" ? { priority: record.priority } : {}),
      ...(record.status ? { status: String(record.status) } : {}),
    })),
  };
}

export async function createProviderDomain(name: string): Promise<ProviderDomain> {
  const result = await resendClient().domains.create({ name });
  if (result.error) throw new Error(result.error.message);
  return shape(result.data);
}

/** Asks the provider to look again, then reads the result. */
export async function checkProviderDomain(id: string): Promise<ProviderDomain> {
  const client = resendClient();
  const verify = await client.domains.verify(id);
  if (verify.error) throw new Error(verify.error.message);
  const result = await client.domains.get(id);
  if (result.error) throw new Error(result.error.message);
  return shape(result.data);
}

export async function removeProviderDomain(id: string): Promise<void> {
  const result = await resendClient().domains.remove(id);
  if (result.error && result.error.name !== "not_found") throw new Error(result.error.message);
}
