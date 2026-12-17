// Shared HTTP helpers for Cloud Edition API routes.

import { getDatabaseUrl, getMaxBodyBytes } from "./config.js";
import { redactString } from "./security/redact.js";

export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, x-api-key, x-goog-api-key, anthropic-version, anthropic-beta, x-bootstrap-token",
};

export function jsonResponse(data, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

export function errorResponse(status, code, message, headers = {}) {
  return jsonResponse({ error: { code, message: redactString(message) } }, { status, headers });
}

export function preflight() {
  return new Response(null, { status: 204, headers: { ...CORS_HEADERS, "Access-Control-Max-Age": "600" } });
}

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

export async function readJsonBody(request, { maxBytes } = {}) {
  const limit = maxBytes ?? getMaxBodyBytes();
  const text = await request.text();
  if (!text) return {};
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > limit) {
    throw new HttpError(413, "body_too_large", `Request body exceeds the ${limit} byte limit`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "invalid_json", "Request body must be a JSON object");
  }
  return parsed;
}

export function methodNotAllowed(allowed) {
  return errorResponse(405, "method_not_allowed", `Allowed methods: ${allowed.join(", ")}`, {
    Allow: allowed.join(", "),
  });
}

// Maps known cloud error types to JSON responses without leaking internals.
export function handleCloudError(error) {
  if (!error) return errorResponse(500, "internal_error", "Internal server error");
  const status = Number(error.status);
  if (status >= 400 && status < 600 && error.code) {
    const headers = { ...(error.headers || {}) };
    if (error.retryAfter) headers["Retry-After"] = String(error.retryAfter);
    return errorResponse(status, error.code, error.message || "Request failed", headers);
  }
  if (error.name === "CloudConfigError" || error.code === "CLOUD_CONFIG") {
    return errorResponse(503, "cloud_not_configured", error.message);
  }
  // Never surface raw database errors or stack traces to clients.
  console.error("[cloud] unhandled error:", redactString(error?.message || String(error)));
  return errorResponse(500, "internal_error", "Internal server error");
}

// Wraps an admin route handler with a consistent config check.
export function ensureCloudConfigured() {
  if (!getDatabaseUrl({ required: false })) {
    throw new HttpError(503, "cloud_not_configured", "CLOUD_DATABASE_URL is not configured");
  }
}
