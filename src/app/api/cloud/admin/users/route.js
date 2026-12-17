import { requireAdmin } from "@/cloud/auth/guards.js";
import { getClientIp } from "@/cloud/auth/session.js";
import { listUsers, createUser, getUserByEmail, logAudit } from "@/cloud/db/repositories.js";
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

export async function GET(request) {
  try {
    ensureCloudConfigured();
    await requireAdmin(request);
    const users = await listUsers();
    return jsonResponse({ users });
  } catch (error) {
    return handleCloudError(error);
  }
}

export async function POST(request) {
  try {
    ensureCloudConfigured();
    const { user: actor } = await requireAdmin(request);
    const body = await readJsonBody(request);
    const email = String(body.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return errorResponse(400, "invalid_email", "A valid email address is required");
    if (typeof body.password !== "string" || body.password.length < 10) {
      return errorResponse(400, "weak_password", "Password must be at least 10 characters");
    }
    const role = body.role === "admin" ? "admin" : "user";
    if (await getUserByEmail(email)) {
      return errorResponse(409, "email_exists", "A user with that email already exists");
    }
    const created = await createUser({ email, password: body.password, role });
    await logAudit({
      actorUserId: actor.id,
      action: "user_created",
      targetType: "user",
      targetId: created.id,
      ip: getClientIp(request),
      metadata: { role },
    });
    return jsonResponse({ user: created }, { status: 201 });
  } catch (error) {
    return handleCloudError(error);
  }
}
