import { requireUser } from "@/cloud/auth/guards.js";
import {
  createSessionToken,
  buildSessionCookie,
  getClientIp,
} from "@/cloud/auth/session.js";
import { verifyUserPassword, updateUserPassword, logAudit } from "@/cloud/db/repositories.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const { user } = await requireUser(request);
    const body = await readJsonBody(request);
    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";

    if (!currentPassword || newPassword.length < 10) {
      return errorResponse(
        400,
        "invalid_request",
        "currentPassword is required and newPassword must be at least 10 characters"
      );
    }
    const verified = await verifyUserPassword(user.email, currentPassword);
    if (!verified) {
      return errorResponse(400, "invalid_current_password", "Current password is incorrect");
    }
    const updated = await updateUserPassword(user.id, newPassword);
    await logAudit({
      actorUserId: user.id,
      action: "password_changed",
      targetType: "user",
      targetId: user.id,
      ip: getClientIp(request),
    });
    const token = await createSessionToken(updated);
    return jsonResponse(
      { ok: true, user: updated },
      { headers: { "Set-Cookie": buildSessionCookie(token, request) } }
    );
  } catch (error) {
    return handleCloudError(error);
  }
}
