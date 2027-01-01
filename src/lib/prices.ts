/**
 * The price list kept in Command Center. No price is written in this app or
 * read from its database. An unreadable list answers null: prices then show as
 * unavailable and checkout stays off.
 */
const PRICE_APP = "convergence";
const CACHE_MS = 60_000;
const RETRY_MS = 10_000;

type PaddleEnvironment = "live" | "sandbox";
export type ListPrice = {
  currency: string;
  monthlyPriceCents: number | null;
  yearlyPriceCents: number | null;
  paddle: Record<PaddleEnvironment, { monthly: string; yearly: string }>;
};
export type PriceList = Map<string, ListPrice>;

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const cents = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;

export function readPriceList(body: unknown): PriceList | null {
  const plans = record(record(record(body).apps)[PRICE_APP]).plans;
  if (!Array.isArray(plans)) return null;
  const list: PriceList = new Map();
  for (const item of plans) {
    const plan = record(item), code = text(plan.code), currency = text(plan.currency);
    if (!code || !/^[A-Z]{3}$/.test(currency)) return null;
    const paddle = record(plan.paddle);
    const ids = (environment: PaddleEnvironment) => ({ monthly: text(record(paddle[environment]).monthly), yearly: text(record(paddle[environment]).yearly) });
    list.set(code, {
      currency,
      // A custom price is agreed with sales, so its "from" figure is never shown as a price.
      monthlyPriceCents: plan.custom === true ? null : cents(plan.monthly),
      yearlyPriceCents: plan.custom === true ? null : cents(plan.yearly),
      paddle: { live: ids("live"), sandbox: ids("sandbox") },
    });
  }
  return list.size ? list : null;
}

let cached: { list: PriceList | null; expires: number } | null = null;

export async function getPriceList(): Promise<PriceList | null> {
  if (cached && cached.expires > Date.now()) return cached.list;
  const url = process.env.PRICE_LIST_URL?.trim() ?? "";
  let list: PriceList | null = null;
  try {
    if (!url.startsWith("https://")) throw new Error("PRICE_LIST_URL is missing or not https");
    const response = await fetch(`${url}?app=${PRICE_APP}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4_000) });
    if (response.ok) list = readPriceList(await response.json());
    if (!list) console.warn("[prices] list not readable, status", response.status);
  } catch (error) {
    console.warn("[prices] list not readable:", error instanceof Error ? error.message : "unknown error");
  }
  cached = { list, expires: Date.now() + (list ? CACHE_MS : RETRY_MS) };
  return list;
}
