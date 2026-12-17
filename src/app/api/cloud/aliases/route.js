import { requireUser, requireAdmin } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import { listAliases, upsertAlias, deleteAlias, logAudit } from "@/cloud/db/repositories.js";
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
    return jsonResponse({ aliases: await listAliases() });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const body = await readJsonBody(request);
    const alias = typeof body.alias === "string" ? body.alias.trim() : "";
    const target = typeof body.target === "string" ? body.target.trim() : "";
    if (!alias || !target || !target.includes("/")) {
      return errorResponse(400, "invalid_request", "alias and target (\"provider/model\") are required");
    }
    const saved = await upsertAlias(alias, target);
    await logAudit({
      actorUserId: user.id,
      action: "alias_upserted",
      targetType: "alias",
      targetId: alias,
      ip: getClientIp(request),
      metadata: { target },
    });
    return jsonResponse({ alias: saved });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function DELETE(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireAdmin(request);
    const url = new URL(request.url);
    const alias = url.searchParams.get("alias");
    if (!alias) return errorResponse(400, "invalid_request", "alias query parameter is required");
    const deleted = await deleteAlias(alias);
    if (!deleted) return errorResponse(404, "not_found", "Alias not found");
    await logAudit({
      actorUserId: user.id,
      action: "alias_deleted",
      targetType: "alias",
      targetId: alias,
      ip: getClientIp(request),
    });
    return jsonResponse({ ok: true });
  } catch (error) {
    return handleCloudError(error);
  }
}
