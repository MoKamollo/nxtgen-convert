import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { sendingDomains } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { EMAIL_PATTERN, emailDomain } from "@/lib/sender-address";
import { checkProviderDomain, removeProviderDomain } from "@/lib/sending-domains";

type Context = { params: Promise<{ id: string }> };

async function find(request: NextRequest, { params }: Context) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const where = and(eq(sendingDomains.id, id), eq(sendingDomains.organizationId, request.headers.get("x-tenant-id")!));
  const [row] = await db.select().from(sendingDomains).where(where).limit(1);
  return row ? { row, where } : null;
}

/** Checks the DNS records again. */
async function POSTHandler(request: NextRequest, context: Context) {
  const found = await find(request, context);
  if (!found) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
  let result;
  try {
    result = await checkProviderDomain(found.row.providerDomainId);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The email provider could not be reached" }, { status: 502 });
  }
  const verified = result.status === "verified";
  const [data] = await db.update(sendingDomains).set({
    status: verified ? "verified" : result.status,
    dnsRecords: result.records,
    verifiedAt: verified ? found.row.verifiedAt ?? new Date() : null,
    lastCheckedAt: new Date(),
    updatedAt: new Date(),
  }).where(found.where).returning();
  return NextResponse.json({ data });
}

/** Saves the addresses people can pick as From Email. */
async function PATCHHandler(request: NextRequest, context: Context) {
  const found = await find(request, context);
  if (!found) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
  const body = await request.json().catch(() => ({})) as { addresses?: unknown };
  if (!Array.isArray(body.addresses) || body.addresses.length > 20) return NextResponse.json({ error: "Add up to 20 addresses" }, { status: 400 });
  const addresses = [...new Set(body.addresses.map((value) => String(value).trim().toLowerCase()))];
  const invalid = addresses.find((address) => !EMAIL_PATTERN.test(address) || emailDomain(address) !== found.row.domain);
  if (invalid !== undefined) return NextResponse.json({ error: `Every address must end with @${found.row.domain}` }, { status: 400 });
  const [data] = await db.update(sendingDomains).set({ addresses, updatedAt: new Date() }).where(found.where).returning();
  return NextResponse.json({ data });
}

async function DELETEHandler(request: NextRequest, context: Context) {
  const found = await find(request, context);
  if (!found) return NextResponse.json({ error: "Domain not found" }, { status: 404 });
  try {
    await removeProviderDomain(found.row.providerDomainId);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The email provider could not be reached" }, { status: 502 });
  }
  await db.delete(sendingDomains).where(found.where);
  return NextResponse.json({ ok: true });
}

export const POST = withApiGuard(POSTHandler);
export const PATCH = withApiGuard(PATCHHandler);
export const DELETE = withApiGuard(DELETEHandler);
