import { getClientIp, createSessionToken, buildSessionCookie } from "@/cloud/auth/session.js";
import { enforceBucket } from "@/cloud/coordination/rateLimiter.js";
import {
  checkLoginLock,
  recordLoginFailure,
  resetLoginFailures,
  verifyUserPassword,
  logAudit,
} from "@/cloud/db/repositories.js";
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
    const ip = getClientIp(request);
    await enforceBucket(`login:ip:${ip}`, 30, 900);

    const body = await readJsonBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (!email || !password) {
      return errorResponse(400, "invalid_request", "Email and password are required");
    }

    const bucket = `login:${email}`;
    const lock = await checkLoginLock(bucket);
    if (lock.locked) {
      return errorResponse(429, "account_locked", "Too many failed attempts; try again later", {
        "Retry-After": String(lock.retryAfter),
      });
    }

    const user = await verifyUserPassword(email, password);
    if (!user) {
      const attempt = await recordLoginFailure(bucket);
      await logAudit({ action: "login_failed", targetType: "user", targetId: null, ip, metadata: { email } });
      const headers = attempt.lockedUntil ? { "Retry-After": String(Math.max(1, Math.ceil((new Date(attempt.lockedUntil).getTime() - Date.now()) / 1000))) } : {};
      return errorResponse(401, "invalid_credentials", "Invalid email or password", headers);
    }

    await resetLoginFailures(bucket);
    await logAudit({ actorUserId: user.id, action: "login", targetType: "user", targetId: user.id, ip });
    const token = await createSessionToken(user);
    return jsonResponse(
      { user },
      { headers: { "Set-Cookie": buildSessionCookie(token, request) } }
    );
  } catch (error) {
    return handleCloudError(error);
  }
}
