import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { googleRedirectUri } from "@/lib/google-oauth";
import { readPlanChoice } from "@/lib/terms-acceptance";

export async function GET(request: NextRequest) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) return NextResponse.redirect(new URL("/login?error=google_unavailable", request.url));

  const state = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: await googleRedirectUri(request.nextUrl.origin),
    response_type: "code",
    scope: "openid email profile",
    access_type: "online",
    state,
    prompt: "select_account",
  });
  const response = NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  response.cookies.set("oauth_state", state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 300,
    path: "/",
  });
  // Carries the plan picked on the sales page across the Google round trip.
  const choice = await readPlanChoice(request.nextUrl.searchParams.get("plan"), request.nextUrl.searchParams.get("billing_period"));
  if (choice.planKey) {
    response.cookies.set("oauth_plan", `${choice.planKey}.${choice.billingPeriod}`, {
      httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: 300, path: "/",
    });
  }
  return response;
}
