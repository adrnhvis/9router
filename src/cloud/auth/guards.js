// Authorization guards for admin dashboard routes.

import { readSession } from "./session.js";

export class AuthError extends Error {
  constructor(message, status = 401, code = "unauthorized") {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

export async function requireUser(request) {
  const session = await readSession(request);
  if (!session) throw new AuthError("Authentication required", 401, "unauthenticated");
  return session;
}

export async function requireAdmin(request) {
  const session = await requireUser(request);
  if (session.user.role !== "admin") {
    throw new AuthError("Administrator role required", 403, "forbidden");
  }
  return session;
}

export function requireCronSecret(request) {
  // CRON_SECRET is the variable Vercel Cron sends as `Authorization: Bearer ...`.
  const expected = process.env.CLOUD_CRON_SECRET || process.env.CRON_SECRET;
  if (!expected || expected.length < 16) {
    throw new AuthError("Cron endpoint is not configured", 503, "cron_not_configured");
  }
  const provided =
    request.headers.get("x-cron-secret") ||
    (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!provided || provided !== expected) {
    throw new AuthError("Invalid cron credentials", 401, "invalid_cron_secret");
  }
  return true;
}

export function requireBootstrapToken(request) {
  const expected = process.env.CLOUD_BOOTSTRAP_TOKEN;
  if (!expected || expected.length < 16) {
    throw new AuthError("Bootstrap is disabled (CLOUD_BOOTSTRAP_TOKEN not set)", 403, "bootstrap_disabled");
  }
  const provided = request.headers.get("x-bootstrap-token");
  if (!provided || provided !== expected) {
    throw new AuthError("Invalid bootstrap token", 401, "invalid_bootstrap_token");
  }
  return true;
}
