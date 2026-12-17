import { requireUser } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import {
  listApiKeys,
  createApiKeyRecord,
  logAudit,
} from "@/cloud/db/repositories.js";
import { parseApiKeyInput } from "@/cloud/validation.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const url = new URL(request.url);
    const all = url.searchParams.get("all") === "true" && user.role === "admin";
    const keys = await listApiKeys(all ? null : user.id);
    return jsonResponse({ keys });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const body = await readJsonBody(request);
    const parsed = parseApiKeyInput(body);
    if (parsed.error) return errorResponse(400, "invalid_request", parsed.error);

    const record = await createApiKeyRecord({
      userId: user.id,
      name: parsed.value.name,
      expiresAt: parsed.value.expiresAt ?? null,
      rateLimitPerMin: parsed.value.rateLimitPerMin ?? null,
      monthlyBudgetUsd: parsed.value.monthlyBudgetUsd ?? null,
      allowedModels: parsed.value.allowedModels ?? [],
    });
    await logAudit({
      actorUserId: user.id,
      action: "api_key_created",
      targetType: "api_key",
      targetId: record.id,
      ip: getClientIp(request),
      metadata: { name: record.name, prefix: record.prefix },
    });
    return jsonResponse(
      {
        key: {
          id: record.id,
          name: record.name,
          prefix: record.prefix,
          last4: record.last4,
          isActive: record.isActive,
          expiresAt: record.expiresAt,
          rateLimitPerMin: record.rateLimitPerMin,
          monthlyBudgetUsd: record.monthlyBudgetUsd,
          allowedModels: record.allowedModels,
          createdAt: record.createdAt,
        },
        secret: record.key,
        warning: "Store this secret now; it is shown only once and cannot be recovered.",
      },
      { status: 201 }
    );
  } catch (error) {
    return handleCloudError(error);
  }
}
