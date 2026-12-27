import { createHash, createHmac, randomBytes } from "crypto";

/**
 * Optional connection to a central billing service that reports the current
 * plan of a workspace. Without BILLING_API_URL, BILLING_API_KEY and
 * BILLING_API_SECRET it stays off and the plan from sign-in is used.
 */
export function isBillingConfigured(): boolean {
  return Boolean(process.env.BILLING_API_URL && process.env.BILLING_API_KEY && process.env.BILLING_API_SECRET);
}

export function signBillingRequest(input: { secret: string; method: string; path: string; query: string; timestamp: string; nonce: string; body?: string }): string {
  const bodyHash = createHash("sha256").update(input.body ?? "").digest("hex");
  return createHmac("sha256", input.secret)
    .update([input.method.toUpperCase(), input.path, input.query, input.timestamp, input.nonce, bodyHash].join("\n"))
    .digest("hex");
}

/** "products.<product>.tier.<name>" becomes "<name>". Another product's tier is ignored. */
export function tierName(topTier: unknown, productKey: string): string | null {
  const match = String(topTier ?? "").trim().toLowerCase().match(/^products\.([a-z0-9_-]+)\.tier\.([a-z0-9_-]+)$/);
  return match && match[1] === productKey.toLowerCase() ? match[2] : null;
}

/** Returns the raw plan name, or null when billing does not manage this workspace. */
export async function fetchBillingPlan(workspaceId: string, productKey: string): Promise<string | null> {
  const url = new URL("v1/plan", `${process.env.BILLING_API_URL!.replace(/\/+$/, "")}/`);
  url.search = `workspace_id=${encodeURIComponent(workspaceId)}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const response = await fetch(url, {
    headers: {
      "X-NXB-Key": process.env.BILLING_API_KEY!,
      "X-NXB-Timestamp": timestamp,
      "X-NXB-Nonce": nonce,
      "X-NXB-Signature": signBillingRequest({ secret: process.env.BILLING_API_SECRET!, method: "GET", path: url.pathname, query: url.search.slice(1), timestamp, nonce }),
    },
    signal: AbortSignal.timeout(5_000),
    cache: "no-store",
  });
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`Billing service returned ${response.status}`);
  const payload = await response.json() as { billing_managed?: boolean; top_tier?: string };
  return payload.billing_managed ? tierName(payload.top_tier, productKey) : null;
}
