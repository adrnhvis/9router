import { buildClearSessionCookie, getClientIp } from "@/cloud/auth/session.js";
import { logAudit } from "@/cloud/db/repositories.js";
import { jsonResponse, handleCloudError, ensureCloudConfigured } from "@/cloud/http.js";
import { safeAuditUser } from "@/cloud/auth/auditSafe.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const user = await safeAuditUser(request);
    if (user) {
      await logAudit({ actorUserId: user.id, action: "logout", targetType: "user", targetId: user.id, ip: getClientIp(request) });
    }
    return jsonResponse({ ok: true }, { headers: { "Set-Cookie": buildClearSessionCookie(request) } });
  } catch (error) {
    return handleCloudError(error);
  }
}
