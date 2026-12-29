import { getAppConfig } from "@/lib/app-config";

export async function googleRedirectUri(origin: string): Promise<string> {
  if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
  const { appUrl } = await getAppConfig();
  return `${appUrl || origin}/api/auth/google/callback`;
}
