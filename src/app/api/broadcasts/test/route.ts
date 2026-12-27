import { and, eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { organizations, users } from "@/db/schema";
import { withApiGuard } from "@/lib/api-guard";
import { reserveUsage } from "@/lib/entitlements";
import { EMAIL_NOT_CONFIGURED, isEmailConfigured, resolveSender, sendEmail } from "@/lib/mailer";
import { escapeHtml } from "@/lib/marketing-email";
import { PlanLimitError } from "@/lib/plan-rules";
import { EMAIL_PATTERN } from "@/lib/sender-address";

async function POSTHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id");
  const userId = request.headers.get("x-user-id");
  if (!orgId || !userId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!isEmailConfigured()) return NextResponse.json({ error: EMAIL_NOT_CONFIGURED }, { status: 503 });
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const fromEmail = String(body.fromEmail ?? "").trim().toLowerCase();
  if (fromEmail && !EMAIL_PATTERN.test(fromEmail)) return NextResponse.json({ error: "Enter a valid from email" }, { status: 400 });

  const [user] = await db.select({ email: users.email, name: users.name, workspace: organizations.name }).from(users)
    .innerJoin(organizations, eq(organizations.id, users.organizationId))
    .where(and(eq(users.id, userId), eq(users.organizationId, orgId))).limit(1);
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

  try {
    const sender = await resolveSender(orgId, { fromName: String(body.fromName ?? "").trim() || user.workspace, fromEmail });
    const reservation = await reserveUsage(orgId, "email_sends");
    try {
      await sendEmail({
        from: sender.from,
        ...(sender.replyTo ? { replyTo: sender.replyTo } : {}),
        to: user.email,
        subject: `[Test] ${String(body.subject ?? "").trim() || "Broadcast"}`.slice(0, 998),
        html: String(body.content ?? "<p>Test broadcast</p>").replace(/\{\{first_name\}\}/gi, escapeHtml(user.name.split(" ")[0])),
      });
    } catch (error) {
      await reservation.release();
      throw error;
    }
    return NextResponse.json({ ok: true, sentTo: user.email, sender: { from: sender.from, replyTo: sender.replyTo ?? null, mode: sender.mode } });
  } catch (error) {
    if (error instanceof PlanLimitError) throw error;
    console.error("[broadcasts:test]", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to send test email" }, { status: 502 });
  }
}

export const POST = withApiGuard(POSTHandler);
