/** Drizzle puts the whole SQL statement and its values in the message. That belongs in the server log only. */
const isDatabaseText = (message: unknown): message is string => typeof message === "string" && message.startsWith("Failed query:");

export const safeErrorMessage = (message: string) => isDatabaseText(message) ? "A database request failed" : message;

/** Replaces database text in an error answer, whichever route wrote it. */
export async function withoutDatabaseText(response: Response): Promise<Response> {
  if (response.status < 400 || !response.headers.get("content-type")?.includes("application/json")) return response;
  const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
  if (!body || !isDatabaseText(body.error)) return response;
  console.error("[api-guard]", body.error);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify({ ...body, error: "This could not be saved. A value may be invalid or already in use." }), { status: response.status, headers });
}
