import { withApiGuard } from "@/lib/api-guard";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { campaigns, organizations } from "@/db/schema";
import { CampaignSendError, requireMarketingSetup, sendCampaign } from "@/lib/campaign-send";
import { EMAIL_PATTERN } from "@/lib/sender-address";
import { getAppConfig } from "@/lib/app-config";
import { publishQStashMessage } from "@/lib/qstash";
import { and, desc, eq, inArray } from "drizzle-orm";

export const maxDuration = 300;

const ALLOWED_STATUSES = ["draft", "scheduled", "sending", "sent"] as const;

type UploadedRecipient = {
  email?: unknown;
  firstName?: unknown;
  lastName?: unknown;
  consentStatus?: unknown;
};

/** A recipient is only kept as sendable when the row or the uploader states consent. */
function normalizeUploadedRecipients(value: unknown, consentConfirmed: boolean) {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const recipients: Array<{ email: string; firstName: string; lastName: string; consentStatus: "granted" | "unknown" }> = [];
  for (const row of value as UploadedRecipient[]) {
    const email = String(row.email ?? "").trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email) || seen.has(email)) continue;
    seen.add(email);
    recipients.push({
      email,
      firstName: String(row.firstName ?? "Subscriber").trim() || "Subscriber",
      lastName: String(row.lastName ?? "").trim(),
      consentStatus: consentConfirmed || row.consentStatus === "granted" ? "granted" : "unknown",
    });
  }
  return recipients.slice(0, 10_000);
}

async function GETHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id");
  if (!orgId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  try {
    const requestedStatus = request.nextUrl.searchParams.get("status");
    const filters = [
      eq(campaigns.organizationId, orgId),
      eq(campaigns.type, "email"),
      inArray(campaigns.status, [...ALLOWED_STATUSES]),
    ];
    if (
      requestedStatus &&
      requestedStatus !== "all" &&
      ALLOWED_STATUSES.includes(requestedStatus as (typeof ALLOWED_STATUSES)[number])
    ) {
      filters.push(eq(campaigns.status, requestedStatus as (typeof ALLOWED_STATUSES)[number]));
    }
    const data = await db
      .select()
      .from(campaigns)
      .where(and(...filters))
      .orderBy(desc(campaigns.createdAt));
    return NextResponse.json({ data, total: data.length });
  } catch (error) {
    console.error("[broadcasts:get]", error);
    return NextResponse.json({ error: "Failed to fetch broadcasts" }, { status: 500 });
  }
}

async function workspaceName(orgId: string): Promise<string> {
  const [row] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  return row?.name ?? "";
}

async function POSTHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id");
  const userId = request.headers.get("x-user-id");
  if (!orgId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  try {
    const body = await request.json();
    const subject = String(body.subject ?? "").trim();
    const fromEmail = String(body.fromEmail ?? "").trim().toLowerCase();
    const fromName = String(body.fromName ?? "").trim() || (await workspaceName(orgId));
    const content = String(body.content ?? "").trim();
    const delivery = String(body.scheduleMode ?? "draft");

    if (!subject || !content) {
      return NextResponse.json(
        { error: "Subject and content are required" },
        { status: 400 },
      );
    }
    if (fromEmail && !EMAIL_PATTERN.test(fromEmail)) {
      return NextResponse.json({ error: "Enter a valid from email" }, { status: 400 });
    }
    if (!new Set(["draft", "send_now", "schedule"]).has(delivery)) {
      return NextResponse.json({ error: "Invalid delivery option" }, { status: 400 });
    }

    const uploadedRecipients = normalizeUploadedRecipients(body.uploadedRecipients, body.uploadConsentConfirmed === true);
    const audienceFilters =
      body.audienceFilters && typeof body.audienceFilters === "object"
        ? { ...(body.audienceFilters as Record<string, unknown>) }
        : {};
    if (body.audience === "upload") {
      if (uploadedRecipients.length === 0) {
        return NextResponse.json(
          { error: "Upload a CSV containing at least one valid email address" },
          { status: 400 },
        );
      }
      if (!uploadedRecipients.some((recipient) => recipient.consentStatus === "granted")) {
        return NextResponse.json(
          { error: "Confirm that the people on this list agreed to receive your emails, or add a consent column" },
          { status: 400 },
        );
      }
      audienceFilters.uploadedOnly = true;
    }

    let scheduledAt: Date | null = null;
    if (delivery === "schedule") {
      scheduledAt = body.scheduledAt ? new Date(String(body.scheduledAt)) : null;
      if (!scheduledAt || Number.isNaN(scheduledAt.getTime())) {
        return NextResponse.json({ error: "Choose a valid schedule date" }, { status: 400 });
      }
      if (scheduledAt.getTime() <= Date.now()) {
        return NextResponse.json({ error: "Schedule date must be in the future" }, { status: 400 });
      }
    }

    if (delivery !== "draft") await requireMarketingSetup(orgId);

    const [created] = await db
      .insert(campaigns)
      .values({
        organizationId: orgId,
        name: String(body.name ?? subject).trim() || subject,
        type: "email",
        status: delivery === "schedule" ? "scheduled" : "draft",
        subject,
        preheader: body.preheader ? String(body.preheader).trim() : null,
        fromName,
        fromEmail: fromEmail || null,
        content,
        audienceFilters,
        scheduledAt,
        settings: uploadedRecipients.length > 0 ? { uploadedRecipients } : {},
        createdById: userId || null,
      })
      .returning();

    if (delivery === "send_now") {
      let deliveryResult: Awaited<ReturnType<typeof sendCampaign>>;
      try {
        deliveryResult = await sendCampaign(orgId, created.id);
      } catch (error) {
        // Blocked before anything went out. The form is still open, so do not leave a copy behind.
        if (error instanceof CampaignSendError) {
          await db.delete(campaigns).where(and(eq(campaigns.id, created.id), eq(campaigns.organizationId, orgId), eq(campaigns.status, "draft")))
            .catch((cleanupError) => console.error("[broadcasts:cleanup]", cleanupError));
        }
        throw error;
      }
      const [sentCampaign] = await db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.id, created.id), eq(campaigns.organizationId, orgId)))
        .limit(1);
      return NextResponse.json(
        { data: sentCampaign ?? created, delivery: deliveryResult },
        { status: 201 },
      );
    }

    if (delivery === "schedule" && scheduledAt) {
      const { appUrl } = await getAppConfig();
      if (!appUrl) {
        await db
          .update(campaigns)
          .set({ status: "draft", scheduledAt: null, updatedAt: new Date() })
          .where(and(eq(campaigns.id, created.id), eq(campaigns.organizationId, orgId)));
        return NextResponse.json(
          { error: "The public app address is required for scheduled delivery" },
          { status: 503 },
        );
      }

      try {
        const destination = new URL(`/api/broadcasts/${created.id}/dispatch`, appUrl).toString();
        const scheduled = await publishQStashMessage({
          destination,
          body: { organizationId: orgId },
          notBefore: scheduledAt,
        });
        const settings = {
          ...(created.settings && typeof created.settings === "object" ? created.settings : {}),
          ...(uploadedRecipients.length > 0 ? { uploadedRecipients } : {}),
          qstashMessageId: scheduled.messageId ?? null,
        };
        const [updated] = await db
          .update(campaigns)
          .set({ settings, updatedAt: new Date() })
          .where(and(eq(campaigns.id, created.id), eq(campaigns.organizationId, orgId)))
          .returning();
        return NextResponse.json({ data: updated ?? created }, { status: 201 });
      } catch (error) {
        console.error("[broadcasts:schedule]", error);
        await db
          .update(campaigns)
          .set({ status: "draft", scheduledAt: null, updatedAt: new Date() })
          .where(and(eq(campaigns.id, created.id), eq(campaigns.organizationId, orgId)));
        return NextResponse.json(
          { error: error instanceof Error ? error.message : "Failed to schedule broadcast" },
          { status: 503 },
        );
      }
    }

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (error) {
    console.error("[broadcasts:post]", error);
    const status = error instanceof CampaignSendError ? error.status : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to create broadcast", ...(error instanceof CampaignSendError ? error.details : {}) },
      { status },
    );
  }
}

export const GET = withApiGuard(GETHandler);
export const POST = withApiGuard(POSTHandler);
