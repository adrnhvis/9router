import { requireAdmin } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import {
  getProvider,
  updateProvider,
  deleteProvider,
  logAudit,
} from "@/cloud/db/repositories.js";
import { parseProviderInput } from "@/cloud/validation.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  try {
    ensureCloudConfigured();
    await requireAdmin(request);
    const { id } = await params;
    const provider = await getProvider(id);
    if (!provider) return errorResponse(404, "not_found", "Provider connection not found");
    return jsonResponse({ provider });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function PATCH(request, { params }) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const { id } = await params;
    const body = await readJsonBody(request);
    const parsed = parseProviderInput(body, { partial: true });
    if (parsed.error) return errorResponse(400, "invalid_request", parsed.error);

    const patch = { ...parsed.value };
    // provider id is immutable after creation
    delete patch.provider;
    if (patch.credentials && Object.keys(patch.credentials).length === 0) {
      delete patch.credentials; // empty credentials object = leave unchanged
    }
    const updated = await updateProvider(id, patch);
    if (!updated) return errorResponse(404, "not_found", "Provider connection not found");
    await logAudit({
      actorUserId: user.id,
      action: "provider_updated",
      targetType: "provider",
      targetId: id,
      ip: getClientIp(request),
      metadata: { fields: Object.keys(patch) },
    });
    return jsonResponse({ provider: updated });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function DELETE(request, { params }) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const { id } = await params;
    const deleted = await deleteProvider(id);
    if (!deleted) return errorResponse(404, "not_found", "Provider connection not found");
    await logAudit({
      actorUserId: user.id,
      action: "provider_deleted",
      targetType: "provider",
      targetId: id,
      ip: getClientIp(request),
    });
    return jsonResponse({ ok: true });
  } catch (error) {
    return handleCloudError(error);
  }
}
