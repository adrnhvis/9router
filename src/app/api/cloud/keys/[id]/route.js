import { requireUser } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import {
  getApiKeyById,
  updateApiKey,
  revokeApiKey,
  logAudit,
} from "@/cloud/db/repositories.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";
import { parseApiKeyInput } from "@/cloud/validation.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request, { params }) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const { id } = await params;
    const ownerFilter = user.role === "admin" ? null : user.id;
    const existing = await getApiKeyById(id, ownerFilter);
    if (!existing) return errorResponse(404, "not_found", "API key not found");

    const body = await readJsonBody(request);
    const parsed = parseApiKeyInput(body, { partial: true });
    if (parsed.error) return errorResponse(400, "invalid_request", parsed.error);

    const updated = await updateApiKey(id, parsed.value, ownerFilter);
    await logAudit({
      actorUserId: user.id,
      action: "api_key_updated",
      targetType: "api_key",
      targetId: id,
      ip: getClientIp(request),
    });
    return jsonResponse({ key: updated });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function DELETE(request, { params }) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const { id } = await params;
    const ownerFilter = user.role === "admin" ? null : user.id;
    const revoked = await revokeApiKey(id, ownerFilter);
    if (!revoked) return errorResponse(404, "not_found", "API key not found");
    await logAudit({
      actorUserId: user.id,
      action: "api_key_revoked",
      targetType: "api_key",
      targetId: id,
      ip: getClientIp(request),
    });
    return jsonResponse({ key: revoked });
  } catch (error) {
    return handleCloudError(error);
  }
}
