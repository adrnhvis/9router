import { requireUser, requireAdmin } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import { listCombos, createCombo, deleteCombo, logAudit } from "@/cloud/db/repositories.js";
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
    await requireUser(request);
    return jsonResponse({ combos: await listCombos() });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const body = await readJsonBody(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return errorResponse(400, "invalid_request", "name is required");
    const models = Array.isArray(body.models) ? body.models.filter((m) => typeof m === "string" && m.trim()) : [];
    if (!models.length) return errorResponse(400, "invalid_request", "models must be a non-empty array of model ids");
    const combo = await createCombo(name, models);
    await logAudit({
      actorUserId: user.id,
      action: "combo_created",
      targetType: "combo",
      targetId: combo.id,
      ip: getClientIp(request),
      metadata: { name },
    });
    return jsonResponse({ combo }, { status: 201 });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function DELETE(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    if (!id) return errorResponse(400, "invalid_request", "id query parameter is required");
    const deleted = await deleteCombo(id);
    if (!deleted) return errorResponse(404, "not_found", "Combo not found");
    await logAudit({
      actorUserId: user.id,
      action: "combo_deleted",
      targetType: "combo",
      targetId: id,
      ip: getClientIp(request),
    });
    return jsonResponse({ ok: true });
  } catch (error) {
    return handleCloudError(error);
  }
}
