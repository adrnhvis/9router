import { requireBootstrapToken } from "@/cloud/auth/guards.js";
import { getClientIp, createSessionToken, buildSessionCookie } from "@/cloud/auth/session.js";
import { enforceBucket } from "@/cloud/coordination/rateLimiter.js";
import { countUsers, createUser, logAudit } from "@/cloud/db/repositories.js";
import {
  readJsonBody,
  jsonResponse,
  errorResponse,
  handleCloudError,
  ensureCloudConfigured,
} from "@/cloud/http.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request) {
  try {
    ensureCloudConfigured();
    requireBootstrapToken(request);
    const ip = getClientIp(request);
    await enforceBucket(`bootstrap:${ip}`, 10, 3600);

    const existing = await countUsers();
    if (existing > 0) {
      return errorResponse(409, "already_bootstrapped", "An administrator account already exists");
    }

    const body = await readJsonBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      return errorResponse(400, "invalid_email", "A valid email address is required");
    }
    if (typeof body.password !== "string" || body.password.length < 10) {
      return errorResponse(400, "weak_password", "Password must be at least 10 characters");
    }

    const user = await createUser({ email, password: body.password, role: "admin" });
    await logAudit({ actorUserId: user.id, action: "bootstrap_admin", targetType: "user", targetId: user.id, ip });
    const token = await createSessionToken(user);
    return jsonResponse(
      { user },
      { status: 201, headers: { "Set-Cookie": buildSessionCookie(token, request) } }
    );
  } catch (error) {
    return handleCloudError(error);
  }
}
