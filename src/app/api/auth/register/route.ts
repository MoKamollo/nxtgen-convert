import { NextRequest, NextResponse } from "next/server";
import { provisionAuthenticatedSession } from "@/lib/auth-provisioning";
import { getAppConfig, spaceUrl } from "@/lib/app-config";
import { discardTermsAcceptance, readPlanChoice, recordTermsAcceptance } from "@/lib/terms-acceptance";
import { checkRateLimit } from "@/lib/rate-limit";
import { clientIp, requestId, isSameOriginMutation, isValidCsrfToken } from "@/lib/request-security";
import { cookieHeader, signSession } from "@/lib/session";

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request) || !isValidCsrfToken(request)) {
    return NextResponse.json({ error: "Request verification failed" }, { status: 403 });
  }
  const id = requestId(request);
  const ip = clientIp(request);
  const userAgent = request.headers.get("user-agent") ?? "unknown";
  let rateLimited = false;
  try {
    const rate = await checkRateLimit(ip, "auth.register", 5, 60 * 60);
    rateLimited = !rate.allowed;
  } catch (err) {
    console.error("[auth.register] Rate limit check failed:", err instanceof Error ? err.message : err);
  }
  if (rateLimited) return NextResponse.json({ error: "Too many registration attempts. Try again later." }, { status: 429 });

  try {
    const body = await request.json();
    const name = String(body.name ?? "").trim().slice(0, 120);
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    if (!name || !email || password.length < 12 || password.length > 256) {
      return NextResponse.json({ error: "Name, valid email, and a password of at least 12 characters are required." }, { status: 400 });
    }

    const config = await getAppConfig();
    const appUrl = config.appUrl || request.nextUrl.origin;
    const choice = await readPlanChoice(body.plan, body.billingPeriod);
    const registerUrl = await spaceUrl("register");
    // Recorded before the account exists: no account is created without its acceptance.
    const acceptanceId = await recordTermsAcceptance({ email, source: "sign_up", ip, choice });
    const regRes = await fetch(registerUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Request-ID": id },
      body: JSON.stringify({ name, email, password, redirect_after_verify: `${appUrl}/api/auth/verified`, product: config.spaceProductKey, ...(choice.planKey ? { plan: choice.planKey, billing_period: choice.billingPeriod } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    const regData = await regRes.json().catch(() => ({}));
    if (!regRes.ok) {
      await discardTermsAcceptance(acceptanceId);
      if (regRes.status === 409) return NextResponse.json({ error: "An account with this email already exists.", code: "account_exists" }, { status: 400 });
      return NextResponse.json({ error: regData.error ?? "Registration failed. Please try again." }, { status: 400 });
    }
    if (regData.status === "verify_email") return NextResponse.json({ ok: true, verify: true });
    if (!regData.user) return NextResponse.json({ error: "Registration response was incomplete." }, { status: 502 });

    const payload = await provisionAuthenticatedSession({
      externalUserId: String(regData.user.id ?? ""),
      externalTenantId: String(regData.user.tenant_id ?? ""),
      email: String(regData.user.email ?? email),
      name: String(regData.user.name ?? name),
      role: regData.user.role,
    }, { ip, userAgent });
    const token = await signSession(payload);
    const response = NextResponse.json({ ok: true, redirect: "/dashboard" });
    response.headers.set("Set-Cookie", cookieHeader(token));
    return response;
  } catch (error) {
    console.error("[auth.register]", error);
    return NextResponse.json({ error: "Registration service unavailable." }, { status: 503 });
  }
}
