import { requireAdmin } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import { setUserActive, logAudit } from "@/cloud/db/repositories.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request, { params }) {
  try {
    ensureCloudConfigured();
    const { user: actor } = await requireAdmin(request);
    const { id } = await params;
    const body = await readJsonBody(request);
    if (typeof body.isActive !== "boolean") {
      return errorResponse(400, "invalid_request", "isActive must be a boolean");
    }
    if (id === actor.id && body.isActive === false) {
      return errorResponse(400, "invalid_request", "Administrators cannot deactivate their own account");
    }
    const updated = await setUserActive(id, body.isActive);
    if (!updated) return errorResponse(404, "not_found", "User not found");
    await logAudit({
      actorUserId: actor.id,
      action: body.isActive ? "user_enabled" : "user_disabled",
      targetType: "user",
      targetId: id,
      ip: getClientIp(request),
    });
    return jsonResponse({ user: updated });
  } catch (error) {
    return handleCloudError(error);
  }
}
