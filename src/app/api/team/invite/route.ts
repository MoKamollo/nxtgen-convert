import { randomBytes } from "crypto";
import { and, eq, gt } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { organizationInvitations, organizationMemberships, organizations, users } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { getAppConfig } from "@/lib/app-config";
import { assertSeatCapacity } from "@/lib/entitlements";
import { isSystemEmailConfigured, sendSystemEmail, SYSTEM_EMAIL_NOT_CONFIGURED } from "@/lib/mailer";
import { invitationEmail } from "@/lib/email-template";
import { hashSensitive } from "@/lib/request-security";

const VALID_ROLES = new Set(["admin", "manager", "member", "viewer"]);

async function POSTHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id")!;
  const inviterId = request.headers.get("x-user-id")!;
  const body = await request.json();
  const name = String(body.name ?? "").trim().slice(0, 120);
  const email = String(body.email ?? "").trim().toLowerCase();
  const role = String(body.role ?? "member");
  if (!name || !/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: "Name and a valid email are required" }, { status: 400 });
  if (!VALID_ROLES.has(role)) return NextResponse.json({ error: "Invalid role" }, { status: 400 });
  if (!isSystemEmailConfigured()) return NextResponse.json({ error: SYSTEM_EMAIL_NOT_CONFIGURED }, { status: 503 });

  const [existingMember] = await db.select({ id: organizationMemberships.id }).from(organizationMemberships)
    .innerJoin(users, eq(users.id, organizationMemberships.userId))
    .where(and(eq(organizationMemberships.organizationId, orgId), eq(users.email, email), eq(organizationMemberships.status, "active"))).limit(1);
  if (existingMember) return NextResponse.json({ error: "This user is already a member" }, { status: 409 });

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = hashSensitive(rawToken);
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
  const [org] = await db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)).limit(1);
  if (!org) return NextResponse.json({ error: "Organization not found" }, { status: 404 });

  await db.update(organizationInvitations).set({ status: "revoked", revokedAt: new Date(), updatedAt: new Date() }).where(and(
    eq(organizationInvitations.organizationId, orgId),
    eq(organizationInvitations.email, email),
    eq(organizationInvitations.status, "pending"),
    gt(organizationInvitations.expiresAt, new Date()),
  ));
  await assertSeatCapacity(orgId, { includePending: true });
  const [invitation] = await db.insert(organizationInvitations).values({
    organizationId: orgId,
    email,
    name,
    role: role as "admin" | "manager" | "member" | "viewer",
    tokenHash,
    invitedByUserId: inviterId,
    expiresAt,
  }).returning({ id: organizationInvitations.id });

  const config = await getAppConfig();
  const appUrl = config.appUrl || request.nextUrl.origin;
  const acceptUrl = `${appUrl}/invite/accept?token=${encodeURIComponent(rawToken)}`;
  try {
    await sendSystemEmail({ to: email, ...invitationEmail({ brand: config.brandName, workspace: org.name, role: String(role), acceptUrl, appUrl }) });
  } catch (error) {
    await db.update(organizationInvitations).set({ status: "delivery_failed", updatedAt: new Date() }).where(eq(organizationInvitations.id, invitation.id));
    return NextResponse.json({ error: "Invitation was not activated because email delivery failed", detail: error instanceof Error ? error.message : undefined }, { status: 502 });
  }

  return NextResponse.json({ ok: true, data: { id: invitation.id, email, role, expiresAt, delivery: "sent" } }, { status: 201 });
}

export const POST = withApiGuard(POSTHandler);
