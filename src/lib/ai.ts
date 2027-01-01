import { createHash, createHmac, randomBytes } from "crypto";

/**
 * Signed connection to the shared NxtGen AI service. Provider keys, models,
 * monthly limits and the trial length all live there and are set in Command
 * Center. This app only sends who is asking and the plan. The secret is never logged.
 */
export const AI_NOT_SET_UP = "AI is not set up yet";
const AI_APP = "convergence";
const AI_BUSY = "AI is busy right now. Please try again in a few minutes.";
const CHAT_TIMEOUT_MS = 90_000;
const READ_TIMEOUT_MS = 5_000;
const CACHE_MS = 60_000;

type Env = Record<string, string | undefined>;
export type AiConfig = { baseUrl: string; secret: string };
export type AiMessage = { role: "system" | "user" | "assistant"; content: string };
export type AiResponse = { status: number; body: Record<string, unknown> };

/** Requests are never signed with a short secret or sent in clear text. */
export function aiConfig(env: Env = process.env): AiConfig | null {
  const baseUrl = (env.AI_SERVICE_URL?.trim() ?? "").replace(/\/+$/, "");
  const secret = env.AI_SERVICE_SECRET?.trim() ?? "";
  return baseUrl.startsWith("https://") && secret.length >= 32 ? { baseUrl, secret } : null;
}

/** The same text and key as nxtgen_ai_request() in the PHP client. */
export function signAiRequest(input: { secret: string; method: string; path: string; query?: string; timestamp: string; nonce: string; body?: string }): string {
  const bodyHash = createHash("sha256").update(input.body ?? "").digest("hex");
  return createHmac("sha256", input.secret)
    .update(["NXA1", input.method.toUpperCase(), input.path, input.query ?? "", input.timestamp, input.nonce, bodyHash].join("\n"))
    .digest("hex");
}

async function aiRequest(method: "GET" | "POST", path: string, json: unknown, timeoutMs: number): Promise<AiResponse | null> {
  const config = aiConfig();
  if (!config) return null;
  const body = json === undefined ? "" : JSON.stringify(json);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(18).toString("base64url");
  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-NXA-Key": AI_APP,
        "X-NXA-Timestamp": timestamp,
        "X-NXA-Nonce": nonce,
        "X-NXA-Signature": signAiRequest({ secret: config.secret, method, path, timestamp, nonce, body }),
      },
      ...(body ? { body } : {}),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const decoded = await response.json().catch(() => null);
    return { status: response.status, body: decoded && typeof decoded === "object" && !Array.isArray(decoded) ? decoded : {} };
  } catch (error) {
    console.warn("[ai] request failed:", error instanceof Error ? error.name : "unknown error");
    return null;
  }
}

/** The message is always fit to show the user. */
export class AiServiceError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "AiServiceError";
    this.code = code;
    this.status = status;
  }
}

/** The answer text, or the reason there is none. */
export function readAiAnswer(response: AiResponse | null): string {
  if (!response) throw new AiServiceError("no_answer", AI_BUSY, 503);
  const { status, body } = response;
  if (status === 200 && body.ok === true) {
    if (typeof body.text === "string" && body.text.trim()) return body.text;
    throw new AiServiceError("empty_answer", "The AI could not answer. Please try again.", 502);
  }
  const code = typeof body.error === "string" ? body.error : "no_answer";
  const notice = (body.notice as { message?: unknown } | null | undefined)?.message;
  if (typeof notice === "string" && notice.trim()) throw new AiServiceError(code, notice, code === "plan_limit_reached" ? 402 : 503);
  if (code === "refused") throw new AiServiceError(code, "The AI declined this request.", 422);
  // A bad signature or an unknown app is a setup fault, not something to retry.
  if (status === 401) throw new AiServiceError(code, AI_NOT_SET_UP, 503);
  throw new AiServiceError(code, status === 0 || status >= 500 ? AI_BUSY : "The AI could not answer. Please try again.", status >= 500 ? 503 : 502);
}

export type AiCaller = { workspace: string; plan: string };

/** One answer. The service counts it against the plan. */
export async function askAi(input: AiCaller & { feature: string; messages: AiMessage[]; maxTokens: number; json?: boolean }): Promise<string> {
  if (!aiConfig()) throw new AiServiceError("not_configured", AI_NOT_SET_UP, 503);
  return readAiAnswer(await aiRequest("POST", "/v1/chat", {
    messages: input.messages,
    workspace: input.workspace,
    plan: input.plan,
    feature: input.feature,
    max_tokens: input.maxTokens,
    ...(input.json ? { json: true } : {}),
  }, CHAT_TIMEOUT_MS));
}

/** The plan code the service counts against. Listed workspaces are the owner's own and have no cap. */
export function aiPlanCode(workspaceId: string, plan: { planKey: string | null; onTrial: boolean }, env: Env = process.env): string {
  const owners = (env.AI_OWNER_WORKSPACE_IDS ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean);
  if (owners.includes(workspaceId.toLowerCase())) return "owner";
  return plan.onTrial ? "trial" : plan.planKey ?? "free";
}

export type AiUsage = { used: number; limit: number | null; wholeTrial: boolean };

export function readAiUsage(response: AiResponse | null): AiUsage | null {
  const usage = response?.status === 200 && response.body.ok === true ? response.body.usage as Record<string, unknown> | undefined : undefined;
  if (!usage || typeof usage.uses !== "number" || (usage.limit !== null && typeof usage.limit !== "number")) return null;
  return { used: usage.uses, limit: usage.limit as number | null, wholeTrial: usage.period === "whole_trial" };
}

/** Reads the count. Nothing is counted and no model is called. */
export async function fetchAiUsage(caller: AiCaller): Promise<AiUsage | null> {
  return readAiUsage(await aiRequest("POST", "/v1/usage", { ...caller, record: false }, READ_TIMEOUT_MS));
}

/** Whole days, 0 when there is no trial, null when the service did not say. */
export function readTrialDays(response: AiResponse | null): number | null {
  const days = response?.status === 200 && response.body.ok === true ? response.body.trial_days : null;
  return typeof days === "number" && Number.isInteger(days) && days >= 0 ? days : null;
}

/** Asked when a trial is offered or started. Without an answer no trial starts, so no length is ever assumed. */
export async function fetchTrialDays(): Promise<number | null> {
  return readTrialDays(await aiRequest("GET", "/v1/settings", undefined, READ_TIMEOUT_MS));
}

export type AiPlanLimits = Map<string, number | null>;

export function readAiPlanLimits(response: AiResponse | null): AiPlanLimits | null {
  const plans = response?.status === 200 && response.body.ok === true ? response.body.plans : null;
  if (!plans || typeof plans !== "object" || Array.isArray(plans)) return null;
  return new Map(Object.entries(plans).filter((entry): entry is [string, number | null] => entry[1] === null || typeof entry[1] === "number"));
}

let cachedLimits: { limits: AiPlanLimits | null; expires: number } | null = null;

/** Each plan's monthly AI limit, for the pricing cards. Null when it cannot be read: the cards then leave the line out. */
export async function getAiPlanLimits(): Promise<AiPlanLimits | null> {
  if (cachedLimits && cachedLimits.expires > Date.now()) return cachedLimits.limits;
  const limits = readAiPlanLimits(await aiRequest("GET", "/v1/health", undefined, READ_TIMEOUT_MS));
  cachedLimits = { limits, expires: Date.now() + (limits ? CACHE_MS : 10_000) };
  return limits;
}
