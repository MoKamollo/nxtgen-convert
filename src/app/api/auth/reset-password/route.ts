import { NextRequest, NextResponse } from "next/server";
import { spaceUrl } from "@/lib/app-config";
import { checkRateLimit } from "@/lib/rate-limit";
import { clientIp, isSameOriginMutation, isValidCsrfToken } from "@/lib/request-security";
import { RESET_TOKEN } from "@/lib/reset-token";

export async function POST(request: NextRequest) {
  if (!isSameOriginMutation(request) || !isValidCsrfToken(request)) {
    return NextResponse.json({ error: "Request verification failed" }, { status: 403 });
  }
  try {
    const rate = await checkRateLimit(clientIp(request), "auth.reset_password", 10, 60 * 60);
    if (!rate.allowed) return NextResponse.json({ error: "Too many requests. Please wait a few minutes and try again." }, { status: 429 });
    const body = await request.json().catch(() => ({}));
    const token = String(body?.token ?? "");
    const password = String(body?.password ?? "");
    if (!RESET_TOKEN.test(token)) return NextResponse.json({ error: "This reset link is not valid. Please request a new one." }, { status: 400 });
    if (password.length < 12 || password.length > 256) return NextResponse.json({ error: "Password must be at least 12 characters." }, { status: 400 });
    const response = await fetch(await spaceUrl("resetPassword"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password }),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload.status === "ok") return NextResponse.json({ ok: true });
    if (response.status === 400 && typeof payload.error === "string") return NextResponse.json({ error: payload.error }, { status: 400 });
    if (response.status === 429) return NextResponse.json({ error: "Too many requests. Please wait a few minutes and try again." }, { status: 429 });
    throw new Error(`account service answered ${response.status}`);
  } catch (error) {
    console.error("[auth.reset_password]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "We could not change the password. Please try again." }, { status: 502 });
  }
}
