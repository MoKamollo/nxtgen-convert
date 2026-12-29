/**
 * The one AI connection. Customers use the default provider. Workspaces listed
 * in AI_GROQ_WORKSPACE_IDS use Groq. A missing key or model never falls back to
 * the other provider: the caller shows AI_NOT_SET_UP instead.
 */
export const AI_NOT_SET_UP = "AI is not set up yet";

const PROVIDERS = {
  openai: { url: "https://api.openai.com/v1/chat/completions", key: "OPENAI_API_KEY", model: "OPENAI_MODEL" },
  groq: { url: "https://api.groq.com/openai/v1/chat/completions", key: "GROQ_API_KEY", model: "GROQ_MODEL" },
} as const;

export type AiProvider = keyof typeof PROVIDERS;
export type AiConnection = { provider: AiProvider; url: string; apiKey: string; model: string };
export type AiMessage = { role: "system" | "user" | "assistant"; content: string };

export function aiConnection(workspaceId: string, env: Record<string, string | undefined> = process.env): AiConnection | null {
  const groqWorkspaces = (env.AI_GROQ_WORKSPACE_IDS ?? "").split(",").map((id) => id.trim().toLowerCase()).filter(Boolean);
  const name = groqWorkspaces.includes(workspaceId.toLowerCase()) ? "groq" : env.AI_PROVIDER_DEFAULT?.trim().toLowerCase() || "openai";
  if (name !== "openai" && name !== "groq") return null;
  const provider = PROVIDERS[name];
  const apiKey = env[provider.key]?.trim(), model = env[provider.model]?.trim();
  return apiKey && model ? { provider: name, url: provider.url, apiKey, model } : null;
}

/** Both providers read the same request. The limit includes the model's own reasoning, so it needs room. */
export async function completeChat(connection: AiConnection, input: { messages: AiMessage[]; maxTokens: number; json?: boolean }): Promise<string> {
  const response = await fetch(connection.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${connection.apiKey}` },
    body: JSON.stringify({
      model: connection.model,
      messages: input.messages,
      max_completion_tokens: input.maxTokens,
      ...(input.json ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(60_000),
    cache: "no-store",
  });
  const body = await response.json().catch(() => null) as { choices?: Array<{ message?: { content?: unknown } }>; error?: { code?: unknown; type?: unknown } } | null;
  if (!response.ok) throw new Error(`${connection.provider} answered ${response.status} (${String(body?.error?.code ?? body?.error?.type ?? "no code")})`);
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error(`${connection.provider} returned an empty answer`);
  return content;
}
