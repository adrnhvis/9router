// API key authentication for the Cloud Edition gateway.
// Accepted headers only: Authorization: Bearer <key>, x-api-key, x-goog-api-key.
// Query-string keys are deliberately NOT accepted (they leak through logs).

import { getApiKeyByRawKey, touchApiKey, getUserById } from "../db/repositories.js";
import { isWellFormedApiKey } from "../security/apiKey.js";

export class ApiKeyError extends Error {
  constructor(message, status = 401, code = "invalid_api_key") {
    super(message);
    this.name = "ApiKeyError";
    this.status = status;
    this.code = code;
  }
}

export function extractApiKeyFromHeaders(request) {
  const auth = request.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    const key = auth.replace(/^Bearer\s+/i, "").trim();
    if (key) return key;
  }
  const xApiKey = request.headers.get("x-api-key");
  if (xApiKey) return xApiKey.trim();
  const googleKey = request.headers.get("x-goog-api-key");
  if (googleKey) return googleKey.trim();
  return null;
}

export function isKeyExpired(record, now = Date.now()) {
  if (!record?.expiresAt) return false;
  const ts = new Date(record.expiresAt).getTime();
  return Number.isFinite(ts) && ts <= now;
}

export async function authenticateApiKey(request, { touch = true } = {}) {
  const raw = extractApiKeyFromHeaders(request);
  if (!raw) throw new ApiKeyError("Missing API key", 401, "missing_api_key");
  if (!isWellFormedApiKey(raw)) throw new ApiKeyError("Invalid API key");
  const record = await getApiKeyByRawKey(raw);
  if (!record || !record.isActive || record.revokedAt) {
    throw new ApiKeyError("Invalid API key");
  }
  if (isKeyExpired(record)) throw new ApiKeyError("API key expired", 401, "expired_api_key");
  const user = await getUserById(record.userId);
  if (!user || !user.isActive) throw new ApiKeyError("API key owner is inactive");
  if (touch) {
    // Best-effort; never fail a request because the last-used write failed.
    touchApiKey(record.id).catch(() => {});
  }
  return { key: record, user };
}

export function assertModelAllowed(key, requestedModel, resolvedModel) {
  const allowed = Array.isArray(key.allowedModels) ? key.allowedModels : [];
  if (!allowed.length) return null;
  const candidates = [requestedModel, resolvedModel].filter(Boolean);
  const ok = candidates.some((candidate) =>
    allowed.some((entry) => entry === "*" || entry === candidate || (entry.endsWith("*") && candidate.startsWith(entry.slice(0, -1))))
  );
  if (ok) return null;
  throw new ApiKeyError(
    `API key is not permitted to use model "${requestedModel}"`,
    403,
    "model_not_allowed"
  );
}
