import { and, eq, ilike, isNull } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { companies, contactConsents, contactImportBatches, contactLifecycleHistory, contacts } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { ImportError, parseContactImport } from "@/lib/contact-import";
import { recordCustomerTimelineEvent } from "@/lib/customer-timeline";
import { assertContactCapacity } from "@/lib/entitlements";
import { hashIdentity, syncContactIdentity } from "@/lib/identity-resolution";
import { PlanLimitError } from "@/lib/plan-rules";

const CHUNK = 100;
const MAX_BYTES = 4 * 1024 * 1024;
const CONSENT_STATEMENT = "I confirm that everyone on this list agreed to receive my emails.";

function calcScore(data: { phone?: string; jobTitle?: string; source: string; status: string }): number {
  const statusBase: Record<string, number> = { vip: 90, customer: 70, prospect: 45, lead: 25, churned: 10 };
  const sourceBonus: Record<string, number> = { referral: 15, organic: 10, event: 8, paid_ads: 5, cold_outreach: 2, other: 3 };
  return Math.min((statusBase[data.status] ?? 25) + 10 + (data.phone ? 5 : 0) + (data.jobTitle ? 5 : 0) + (sourceBonus[data.source] ?? 0), 100);
}

async function POSTHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id");
  const userId = request.headers.get("x-user-id");
  if (!orgId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Choose a CSV file" }, { status: 400 });
    if (file.size > MAX_BYTES) return NextResponse.json({ error: "CSV files must be 4 MB or smaller" }, { status: 413 });

    const existing = await db.select({ email: contacts.email }).from(contacts).where(and(eq(contacts.organizationId, orgId), isNull(contacts.archivedAt)));
    const { rows, skipped, total, consentBasis, customFieldNames } = parseContactImport(await file.text(), {
      consentConfirmed: formData.get("consentConfirmed") === "true",
      existingEmails: new Set(existing.flatMap((row) => row.email ? [row.email.trim().toLowerCase()] : [])),
    });
    const report = { skipped: skipped.length, skippedRows: skipped.slice(0, 200), total };
    if (rows.length === 0) return NextResponse.json({ error: "No contacts could be imported from this file", ...report }, { status: 400 });

    // The whole file is checked first, so a file that does not fit adds nothing.
    await assertContactCapacity(orgId, rows.length);
    hashIdentity("email", rows[0].email);

    const [batch] = await db.insert(contactImportBatches).values({
      organizationId: orgId,
      createdByUserId: userId,
      fileName: file.name.slice(0, 200),
      consentBasis,
      consentStatement: consentBasis === "confirmation" ? CONSENT_STATEMENT : null,
      totalRows: total,
      skippedRows: skipped.length,
    }).returning({ id: contactImportBatches.id });

    const companyIds = new Map<string, string>();
    for (const name of new Set(rows.flatMap((row) => row.company ? [row.company] : []))) {
      if (companyIds.has(name.toLowerCase())) continue;
      const [match] = await db.select({ id: companies.id }).from(companies)
        .where(and(eq(companies.organizationId, orgId), ilike(companies.name, name.replace(/[\\%_]/g, "\\$&")))).limit(1);
      const [company] = match ? [match] : await db.insert(companies).values({ organizationId: orgId, name }).returning({ id: companies.id });
      companyIds.set(name.toLowerCase(), company.id);
    }

    let inserted = 0;
    for (let index = 0; index < rows.length; index += CHUNK) {
      const chunk = rows.slice(index, index + CHUNK);
      const created = await db.insert(contacts).values(chunk.map((row) => {
        const status = row.status ?? "lead";
        const source = row.source ?? "import";
        return {
          organizationId: orgId,
          firstName: row.firstName,
          lastName: row.lastName ?? null,
          email: row.email,
          phone: row.phone ?? null,
          status,
          jobTitle: row.jobTitle ?? null,
          companyId: row.company ? companyIds.get(row.company.toLowerCase()) ?? null : null,
          source,
          score: calcScore({ phone: row.phone, jobTitle: row.jobTitle, source, status }),
          tags: row.tags,
          customFields: row.customFields,
        };
      })).returning({ id: contacts.id, email: contacts.email, phone: contacts.phone, status: contacts.status, source: contacts.source, createdAt: contacts.createdAt });

      const consentByEmail = new Map(chunk.map((row) => [row.email, row.consent]));
      const consents = created.flatMap((contact) => {
        const consent = consentByEmail.get(contact.email ?? "");
        return consent ? [{
          organizationId: orgId, contactId: contact.id, channel: "email", purpose: "marketing", status: consent,
          lawfulBasis: consent === "granted" ? "consent" : null, source: "csv_import",
          evidence: { importBatchId: batch.id, basis: consentBasis }, recordedByUserId: userId,
        }] : [];
      });
      if (consents.length) await db.insert(contactConsents).values(consents);
      await db.insert(contactLifecycleHistory).values(created.map((contact) => ({
        organizationId: orgId, contactId: contact.id, fromStage: null, toStage: contact.status ?? "lead", source: "csv_import", actorUserId: userId,
      })));
      for (const contact of created) {
        await syncContactIdentity({ organizationId: orgId, contactId: contact.id, type: "email", rawValue: contact.email, source: "csv_import" });
        await syncContactIdentity({ organizationId: orgId, contactId: contact.id, type: "phone", rawValue: contact.phone, source: "csv_import" });
        await recordCustomerTimelineEvent({
          organizationId: orgId, contactId: contact.id, sourceType: "contact", sourceId: contact.id,
          eventType: "contact.imported", summary: "Contact imported from CSV", actorUserId: userId,
          idempotencyKey: `contact.imported:${contact.id}`, metadata: { source: contact.source, importBatchId: batch.id }, occurredAt: contact.createdAt,
        });
      }
      inserted += created.length;
      await db.update(contactImportBatches).set({ insertedRows: inserted }).where(eq(contactImportBatches.id, batch.id));
    }

    return NextResponse.json({ importId: batch.id, inserted, ...report, consented: rows.filter((row) => row.consent === "granted").length, customFields: customFieldNames });
  } catch (error) {
    if (error instanceof PlanLimitError) throw error;
    if (error instanceof ImportError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error("[contacts/import]", error);
    if (error instanceof Error && error.message.includes("IDENTITY_HASHING_SECRET")) return NextResponse.json({ error: "Identity resolution is not configured" }, { status: 503 });
    return NextResponse.json({ error: "The CSV could not be processed" }, { status: 500 });
  }
}

export const POST = withApiGuard(POSTHandler);
