import { withApiGuard } from "@/lib/api-guard";
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/db";
import { workflows } from "@/db/schema";
import { eq } from "drizzle-orm";
import { AI_NOT_SET_UP, aiConfig, askAi } from "@/lib/ai";
import { aiFailure } from "@/lib/ai-failure";
import { validateWorkflowDefinition } from "@/lib/workflow-validation";
import { createDraftWorkflowVersion } from "@/lib/workflow-versions";
import { aiCaller, assertWorkflowCapacity, getEntitlements } from "@/lib/entitlements";
import { PlanLimitError } from "@/lib/plan-rules";

export const maxDuration = 120;

function extractJson(value: string) {
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ?? value;
  const start = fenced.indexOf("{"); const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No JSON object returned");
  return JSON.parse(fenced.slice(start, end + 1)) as Record<string, unknown>;
}

async function POSTHandler(request: NextRequest) {
  const orgId = request.headers.get("x-tenant-id");
  const userId = request.headers.get("x-user-id");
  if (!orgId) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  try {
    const { description } = await request.json();
    if (!String(description ?? "").trim()) return NextResponse.json({ error: "Describe the workflow you want" }, { status: 400 });
    if (!aiConfig()) return NextResponse.json({ error: AI_NOT_SET_UP }, { status: 503 });
    await assertWorkflowCapacity(orgId);
    const entitlements = await getEntitlements(orgId);
    const answer = await askAi({
      ...aiCaller(orgId, entitlements),
      feature: "workflow-draft",
      json: true,
      maxTokens: 8_192,
      messages: [
        { role: "system", content: "Return only valid JSON with this exact shape: {\"name\":string,\"description\":string,\"trigger\":{\"event\":string},\"steps\":[{\"type\":string,\"action\":string,\"config\":object}]}. Use only these implemented triggers: contact.created, deal.stage_changed, manual. Use only these implemented step types: send_email, wait, create_activity, update_contact. Each step must have {type,config}." },
        { role: "user", content: String(description) },
      ],
    }).catch((error: unknown) => aiFailure("ai-generate", error, entitlements));
    if (answer instanceof NextResponse) return answer;
    const generated = extractJson(answer);
    if (!generated.name || !generated.trigger || !Array.isArray(generated.steps)) throw new Error("Invalid workflow structure");
    const definition = validateWorkflowDefinition({ trigger: generated.trigger, steps: generated.steps });
    const [created] = await db.insert(workflows).values({ organizationId: orgId, name: String(generated.name).slice(0, 120), description: String(generated.description ?? description).slice(0, 2000), status: "draft", trigger: definition.trigger, steps: definition.steps, createdById: userId || null }).returning();
    try {
      const version = await createDraftWorkflowVersion({ organizationId: orgId, workflowId: created.id, definition, createdById: userId || null });
      return NextResponse.json({ data: created, draftVersion: version.version }, { status: 201 });
    } catch (versionError) {
      await db.delete(workflows).where(eq(workflows.id, created.id));
      throw versionError;
    }
  } catch (error) {
    if (error instanceof PlanLimitError) throw error;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to generate workflow" }, { status: 500 });
  }
}

export const POST = withApiGuard(POSTHandler);
