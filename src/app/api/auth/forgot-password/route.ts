import { NextRequest, NextResponse } from "next/server";
import { getAppConfig, spaceUrl } from "@/lib/app-config";
import { checkRateLimit } from "@/lib/rate-limit";
import { clientIp, isSameOriginMutation, isValidCsrfToken } from "@/lib/request-security";

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request) || !isValidCsrfToken(request)) {
    return NextResponse.json({ error: "Request verification failed" }, { status: 403 });
  }
  const rate = await checkRateLimit(clientIp(request), "auth.forgot_password", 5, 60 * 60);
  if (!rate.allowed) return NextResponse.json({ error: "Too many requests. Please wait a few minutes and try again." }, { status: 429 });
  try {
    const body = await request.json();
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }
    const { spaceProductKey } = await getAppConfig();
    const response = await fetch(await spaceUrl("forgotPassword"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, product: spaceProductKey }),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return NextResponse.json({ error: payload.error ?? payload.message ?? "Could not send reset link" }, { status: response.status });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[auth.forgot_password]", error);
    return NextResponse.json({ error: "The account service is unavailable. Try again later." }, { status: 502 });
  }
}
