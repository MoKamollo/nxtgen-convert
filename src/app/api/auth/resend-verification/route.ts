import { NextRequest, NextResponse } from "next/server";
import { getAppConfig, spaceUrl } from "@/lib/app-config";
import { checkRateLimit } from "@/lib/rate-limit";
import { clientIp, isSameOriginMutation, isValidCsrfToken } from "@/lib/request-security";
import { EMAIL_PATTERN } from "@/lib/sender-address";

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request) || !isValidCsrfToken(request)) {
    return NextResponse.json({ error: "Request verification failed" }, { status: 403 });
  }
  const rate = await checkRateLimit(clientIp(request), "auth.resend_verification", 5, 60 * 60);
  if (!rate.allowed) return NextResponse.json({ error: "Too many requests. Try again later." }, { status: 429 });
  try {
    const body = await request.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!EMAIL_PATTERN.test(email)) return NextResponse.json({ error: "Enter a valid email address" }, { status: 400 });
    const { spaceProductKey } = await getAppConfig();
    const response = await fetch(await spaceUrl("resendVerification"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, product: spaceProductKey }),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    if (!response.ok) return NextResponse.json({ error: "Could not send the email. Try again in a few minutes." }, { status: 502 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[auth.resend_verification]", error);
    return NextResponse.json({ error: "The account service is unavailable. Try again later." }, { status: 502 });
  }
}
