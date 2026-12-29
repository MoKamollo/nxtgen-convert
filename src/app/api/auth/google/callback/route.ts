import { NextRequest, NextResponse } from "next/server";
import { getAppConfig, spaceUrl } from "@/lib/app-config";
import { googleRedirectUri } from "@/lib/google-oauth";
import { hasTermsAcceptance, readPlanChoice, recordTermsAcceptance } from "@/lib/terms-acceptance";
import { provisionAuthenticatedSession } from "@/lib/auth-provisioning";
import { COOKIE_NAME, signSession } from "@/lib/session";
import { clientIp } from "@/lib/request-security";

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const error = request.nextUrl.searchParams.get("error");
  const cookieState = request.cookies.get("oauth_state")?.value;
  const clearState = (response: NextResponse) => {
    response.cookies.set("oauth_state", "", { maxAge: 0, path: "/" });
    response.cookies.set("oauth_plan", "", { maxAge: 0, path: "/" });
    return response;
  };

  if (error || !code) return clearState(NextResponse.redirect(new URL("/login?error=google_cancelled", request.url)));
  if (!state || !cookieState || state !== cookieState) return clearState(NextResponse.redirect(new URL("/login?error=invalid_state", request.url)));
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET || !process.env.SPACE_API_SECRET) {
    return clearState(NextResponse.redirect(new URL("/login?error=google_not_configured", request.url)));
  }

  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: await googleRedirectUri(request.nextUrl.origin),
        grant_type: "authorization_code",
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!tokenRes.ok) throw new Error("token_exchange_failed");
    const tokens = await tokenRes.json();
    const userRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!userRes.ok) throw new Error("userinfo_failed");
    const googleUser = await userRes.json();
    if (!googleUser.email_verified) return clearState(NextResponse.redirect(new URL("/login?error=email_not_verified", request.url)));

    const { spaceProductKey } = await getAppConfig();
    const spaceRes = await fetch(await spaceUrl("googleOauth"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Space-API-Secret": process.env.SPACE_API_SECRET },
      body: JSON.stringify({ google_id: googleUser.sub, email: googleUser.email, name: googleUser.name ?? googleUser.email, product: spaceProductKey }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!spaceRes.ok) throw new Error("space_auth_failed");
    const spaceData = await spaceRes.json();
    if (!spaceData.user) throw new Error("space_identity_missing");

    const payload = await provisionAuthenticatedSession({
      externalUserId: String(spaceData.user.id ?? ""),
      externalTenantId: String(spaceData.user.tenant_id ?? ""),
      email: String(spaceData.user.email ?? googleUser.email),
      name: String(spaceData.user.name ?? googleUser.name ?? googleUser.email),
      role: spaceData.user.role,
    }, { ip: clientIp(request), userAgent: request.headers.get("user-agent") ?? "unknown" });
    if (!(await hasTermsAcceptance(payload.userId))) {
      const [plan, period] = (request.cookies.get("oauth_plan")?.value ?? "").split(".");
      await recordTermsAcceptance({ email: payload.email, source: "google", ip: clientIp(request), choice: await readPlanChoice(plan, period), userId: payload.userId });
    }
    const token = await signSession(payload);
    const response = NextResponse.redirect(new URL("/dashboard", request.url));
    response.cookies.set(COOKIE_NAME, token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 12, secure: process.env.NODE_ENV === "production" });
    return clearState(response);
  } catch (error) {
    console.error("[google.oauth]", error);
    return clearState(NextResponse.redirect(new URL("/login?error=google_failed", request.url)));
  }
}
